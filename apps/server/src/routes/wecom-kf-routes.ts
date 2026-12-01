import type { FastifyInstance } from 'fastify';
import type { WeComKfClient } from '../channels/wecom-kf-client.js';
import type { CompanionOrchestrator } from '../services/companion-orchestrator.js';

export function registerWeComKfRoutes(
  app: FastifyInstance,
  deps: {
    wecomClient: WeComKfClient;
    orchestrator: CompanionOrchestrator;
  }
): void {
  // Accept raw XML bodies from Enterprise WeChat callbacks
  app.addContentTypeParser(['application/xml', 'text/xml'], { parseAs: 'string' }, (_req, body, done) => {
    done(null, body);
  });

  // Official WeCom callback URL verification (GET)
  app.get('/webhooks/wecom/kf', async (request, reply) => {
    const q = request.query as {
      msg_signature?: string;
      timestamp?: string;
      nonce?: string;
      echostr?: string;
    };
    try {
      const plain = deps.wecomClient.verifyCallbackUrl({
        msgSignature: String(q.msg_signature ?? ''),
        timestamp: String(q.timestamp ?? ''),
        nonce: String(q.nonce ?? ''),
        echostr: String(q.echostr ?? '')
      });
      return reply.type('text/plain').send(plain);
    } catch (err) {
      return reply.code(403).send(err instanceof Error ? err.message : 'Verification failed');
    }
  });

  // Official WeCom encrypted event callback (POST) — responds 200 immediately, syncs asynchronously
  app.post('/webhooks/wecom/kf', async (request, reply) => {
    const q = request.query as {
      msg_signature?: string;
      timestamp?: string;
      nonce?: string;
    };
    try {
      const event = deps.wecomClient.parseCallbackEvent({
        msgSignature: String(q.msg_signature ?? ''),
        timestamp: String(q.timestamp ?? ''),
        nonce: String(q.nonce ?? ''),
        rawXmlBody: typeof request.body === 'string' ? request.body : ''
      });

      // Respond within 5s requirement and pull messages asynchronously via kf/sync_msg
      void deps.orchestrator.handleWeComCallbackEvent(event).catch(() => {});
      return reply.type('text/plain').send('success');
    } catch (err) {
      return reply.code(403).send(err instanceof Error ? err.message : 'Invalid callback');
    }
  });
}
