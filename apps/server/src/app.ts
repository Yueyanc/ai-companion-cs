import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  AdminUserRepository,
  ClientRepository,
  ConversationRepository,
  FollowupRepository,
  KnowledgeRepository,
  openCompanionDatabase,
  type CompanionDatabase
} from '@companion/db';
import { CompanionAgent } from './ai/companion-agent.js';
import { EmbeddingAndRerankClient } from './ai/embedding-rerank.js';
import { AdminAuthManager, createAdminAuthPreHandler } from './auth/admin-auth.js';
import { FeishuAuthManager } from './channels/feishu-auth-manager.js';
import { FeishuSyncClient } from './channels/feishu-sync-client.js';
import { QaDistiller } from './channels/qa-distiller.js';
import { WeComMessageDebouncer } from './channels/wecom-debouncer.js';
import { WeComKfClient } from './channels/wecom-kf-client.js';
import type { ServerConfig } from './config.js';
import { CompanionScheduler } from './jobs/scheduler.js';
import { registerAuthRoutes } from './routes/auth-routes.js';
import { registerClientRoutes } from './routes/client-routes.js';
import { registerConversationRoutes } from './routes/conversation-routes.js';
import { registerKnowledgeRoutes } from './routes/knowledge-routes.js';
import { registerMediaRoutes } from './routes/media-routes.js';
import { registerPublicChatRoutes } from './routes/public-chat-routes.js';
import { registerSettingsRoutes } from './routes/settings-routes.js';
import { registerSystemRoutes } from './routes/system-routes.js';
import { registerTaskRoutes } from './routes/task-routes.js';
import { registerWeComKfRoutes } from './routes/wecom-kf-routes.js';
import { BackgroundTaskManager } from './services/background-task-manager.js';
import { CompanionOrchestrator } from './services/companion-orchestrator.js';
import { MediaStore } from './services/media-store.js';
import { SettingsManager } from './services/settings-manager.js';
import { VersionService } from './system/version-service.js';

export interface CompanionRuntime {
  app: FastifyInstance;
  db: CompanionDatabase;
  orchestrator: CompanionOrchestrator;
  wecomClient: WeComKfClient;
  feishuAuthManager: FeishuAuthManager;
  mediaStore: MediaStore;
  taskManager: BackgroundTaskManager;
  close(): Promise<void>;
}

export interface CreateServerOptions {
  config: ServerConfig;
  enableScheduler?: boolean;
  logger?: boolean;
}

export async function createCompanionServer(
  options: CreateServerOptions
): Promise<CompanionRuntime> {
  const { config } = options;

  const db = await openCompanionDatabase({
    databaseUrl: config.databaseUrl,
    embeddingDimensions: config.embeddingDimensions
  });

  const adminUserRepo = new AdminUserRepository(db);
  const knowledgeRepo = new KnowledgeRepository(db);
  const clientRepo = new ClientRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const followupRepo = new FollowupRepository(db);

  const embedder = new EmbeddingAndRerankClient(config.embedding, config.rerank);
  const feishuClient = new FeishuSyncClient(config.feishu);
  const feishuAuthManager = new FeishuAuthManager(
    config.feishu,
    () => feishuClient.resolveDriver(),
    followupRepo
  );
  feishuClient.setUserTokenProvider(() => feishuAuthManager.getValidOpenApiUserToken());
  const qaDistiller = new QaDistiller(config.llm);
  const wecomClient = new WeComKfClient(config.wecom);
  const mediaStore = new MediaStore(config.databaseUrl);
  const taskManager = new BackgroundTaskManager(followupRepo);
  await taskManager.hydrateFromDb();

  let agent!: CompanionAgent;
  const orchestrator = new CompanionOrchestrator(
    knowledgeRepo,
    clientRepo,
    conversationRepo,
    followupRepo,
    embedder,
    feishuClient,
    qaDistiller,
    wecomClient,
    () => agent,
    () => config.wecom.defaultOpenKfId,
    mediaStore,
    taskManager
  );

  agent = new CompanionAgent(
    config.llm,
    knowledgeRepo,
    clientRepo,
    conversationRepo,
    followupRepo,
    embedder,
    orchestrator,
    config.agent,
    mediaStore,
    feishuClient
  );

  const debouncer = new WeComMessageDebouncer(config.wecom.debounceMs, async batch => {
    await orchestrator.processCustomerMessageBatch({
      openKfId: batch.openKfId,
      externalUserId: batch.externalUserId,
      messages: batch.messages,
      combinedContent: batch.combinedContent,
      attachments: batch.attachments,
      deliverViaWeCom: true
    });
  });
  orchestrator.attachDebouncer(debouncer);

  const settingsManager = new SettingsManager(config, followupRepo, {
    embedder,
    feishuClient,
    wecomClient,
    onApplied: () => {
      feishuClient.refreshSdkClient();
      wecomClient.resetTokenCache();
      debouncer.setDelayMs(config.wecom.debounceMs);
    }
  });
  await settingsManager.hydrateFromDb();

  const scheduler =
    options.enableScheduler !== false
      ? new CompanionScheduler(config.databaseUrl, db.driver, {
          runFollowupCheck: async () => {
            await orchestrator.processDueFollowups();
          },
          runKnowledgeSync: async () => {
            await orchestrator.syncAllEnabledSources();
          }
        })
      : null;

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 64 * 1024 * 1024
  });
  await app.register(fastifyCookie);

  const authManager = new AdminAuthManager({
    authRequired: Boolean(config.adminPassword),
    initialUsername: config.adminUsername,
    initialPassword: config.adminPassword,
    envSessionSecret: config.sessionSecret,
    adminUserRepo,
    followupRepo
  });
  await authManager.initialize();

  app.addHook('preHandler', createAdminAuthPreHandler(authManager));

  const versionService = new VersionService(config.build);

  app.get('/api/health', async () => ({
    ok: true,
    service: 'ai-companion-cs',
    version: config.build.version,
    commitSha: config.build.commitSha,
    buildDate: config.build.buildDate,
    buildType: config.build.buildType,
    databaseDriver: db.driver,
    timestamp: new Date().toISOString()
  }));

  registerAuthRoutes(app, authManager);
  registerSystemRoutes(app, { versionService });
  registerTaskRoutes(app, {
    taskManager,
    retryTask: taskId => orchestrator.retryBackgroundTask(taskId)
  });
  registerSettingsRoutes(app, { settingsManager, orchestrator });
  registerWeComKfRoutes(app, { wecomClient, orchestrator });
  registerKnowledgeRoutes(app, { knowledgeRepo, embedder, orchestrator, feishuAuthManager, mediaStore });
  registerMediaRoutes(app, { mediaStore, feishuClient });
  registerPublicChatRoutes(app, {
    authManager,
    clientRepo,
    conversationRepo,
    orchestrator,
    mediaStore,
    feishuClient,
    getBrandName: () => config.agent.brandName
  });
  registerClientRoutes(app, { clientRepo, followupRepo, orchestrator });
  registerConversationRoutes(app, {
    db,
    knowledgeRepo,
    clientRepo,
    conversationRepo,
    followupRepo,
    agent,
    embedder,
    wecomClient,
    feishuClient,
    orchestrator,
    mediaStore,
    getLlmModel: () => config.llm.model
  });

  if (config.webDistDir) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/'
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/webhooks/')) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: '接口不存在' });
      }
      return reply.sendFile('index.html');
    });
  }

  if (scheduler) {
    await scheduler.start();
  }

  return {
    app,
    db,
    orchestrator,
    wecomClient,
    feishuAuthManager,
    mediaStore,
    taskManager,
    async close() {
      feishuAuthManager.stopAll();
      debouncer.stop();
      if (scheduler) await scheduler.stop();
      await taskManager.close();
      await app.close();
      await db.close();
      await mediaStore.close();
    }
  };
}
