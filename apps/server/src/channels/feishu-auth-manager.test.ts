import { describe, expect, it } from 'vitest';
import {
  buildLarkCliLoginArgs,
  FEISHU_CORE_DOCS_READONLY_SCOPES,
  FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES,
  FEISHU_GROUP_CHAT_READONLY_SCOPES,
  FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES,
  OPENAPI_SCOPES_BY_PRESET,
  resolveFeishuPresetScopes
} from './feishu-auth-manager.js';

const FORBIDDEN_SCOPES = [
  'space:document:delete',
  'space:document:move',
  'space:folder:create',
  'docx:document:create',
  'docx:document:write_only',
  'docs:document.media:upload',
  'docs:document.comment:create',
  'docs:document.comment:delete',
  'docs:permission.member:create',
  'docs:permission.member:delete',
  'docs:permission.member:transfer',
  'drive:file:upload',
  'wiki:node:create',
  'wiki:space:write_only',
  'base:app:update',
  'im:message',
  'im:message:recall',
  'im:message:update',
  'im:message.send_as_user',
  'im:message.p2p_msg:get_as_user',
  'im:chat:create_by_user',
  'im:chat:update',
  'im:chat.members:write_only',
  'search:message'
];

describe('Feishu minimal QR OAuth scopes', () => {
  it('never passes broad --domain or --recommend flags to lark-cli auth login', () => {
    for (const preset of ['docs_and_groups', 'docs_only', 'groups_only'] as const) {
      const args = buildLarkCliLoginArgs(preset);
      expect(args).not.toContain('--domain');
      expect(args).not.toContain('--recommend');
      expect(args.slice(0, 3)).toEqual(['auth', 'login', '--scope']);
      expect(args).toContain('--no-wait');
      expect(args).toContain('--json');
    }
  });

  it('requests strictly read-only cloud docs + read-only group chat + image/video download for docs_and_groups', () => {
    const scopes = resolveFeishuPresetScopes('docs_and_groups');

    expect(scopes).toContain('offline_access');
    for (const expected of [
      ...FEISHU_CORE_DOCS_READONLY_SCOPES,
      ...FEISHU_DOCS_MEDIA_DOWNLOAD_SCOPES,
      ...FEISHU_GROUP_CHAT_READONLY_SCOPES,
      ...FEISHU_GROUP_MEDIA_DOWNLOAD_SCOPES
    ]) {
      expect(scopes).toContain(expected);
    }

    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }

    expect(OPENAPI_SCOPES_BY_PRESET.docs_and_groups.split(/\s+/)).toEqual(scopes);
  });

  it('keeps docs_only limited to cloud docs read-only + doc/drive media download with zero IM scopes', () => {
    const scopes = resolveFeishuPresetScopes('docs_only');

    expect(scopes).toContain('docs:document.media:download');
    expect(scopes).toContain('drive:file:download');
    expect(scopes.some(s => s.startsWith('im:'))).toBe(false);
    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }
  });

  it('keeps groups_only limited to group chat read-only + IM media download with zero doc or DM scopes', () => {
    const scopes = resolveFeishuPresetScopes('groups_only');

    expect(scopes).toEqual([
      'offline_access',
      'im:chat:read',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource'
    ]);
    expect(scopes).not.toContain('im:message.p2p_msg:get_as_user');
    expect(scopes).not.toContain('im:message.send_as_user');
    expect(scopes.some(s => s.startsWith('docx:') || s.startsWith('wiki:') || s.startsWith('drive:'))).toBe(
      false
    );
  });

  it('intersects with enabled app scopes to include optional cloud-doc read-only scopes and exclude unenabled or write scopes', () => {
    const appScopes = new Set([
      'offline_access',
      'docx:document:readonly',
      'docs:document.content:read',
      'docs:document.media:download',
      'drive:file:download',
      'sheets:spreadsheet:readonly',
      'bitable:app:readonly',
      'slides:presentation:read',
      'im:chat:readonly',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource',
      // Write / DM scopes enabled on the Feishu app MUST still be filtered out:
      'space:document:delete',
      'docx:document:create',
      'im:message',
      'im:message.p2p_msg:get_as_user',
      'im:message.send_as_user',
      'base:app:update'
    ]);

    const scopes = resolveFeishuPresetScopes('docs_and_groups', appScopes);
    expect(scopes).toContain('docx:document:readonly');
    expect(scopes).toContain('docs:document.content:read');
    expect(scopes).toContain('docs:document.media:download');
    expect(scopes).toContain('drive:file:download');
    expect(scopes).toContain('sheets:spreadsheet:readonly');
    expect(scopes).toContain('bitable:app:readonly');
    expect(scopes).toContain('slides:presentation:read');
    expect(scopes).toContain('im:chat:readonly');
    expect(scopes).not.toContain('im:chat:read');
    expect(scopes).toContain('im:message:readonly');
    expect(scopes).toContain('im:message.group_msg:get_as_user');
    expect(scopes).toContain('im:resource');

    // Unenabled core scopes are excluded to avoid OAuth error 20027
    expect(scopes).not.toContain('wiki:space:read');
    // Forbidden write / DM scopes are NEVER included even if enabled on the app
    for (const forbidden of FORBIDDEN_SCOPES) {
      expect(scopes).not.toContain(forbidden);
    }
  });

  it('falls back to core scopes if enabledAppScopes has no matching functional scopes', () => {
    const scopes = resolveFeishuPresetScopes('groups_only', new Set(['offline_access']));
    expect(scopes).toEqual([
      'offline_access',
      'im:chat:read',
      'im:message:readonly',
      'im:message.group_msg:get_as_user',
      'im:resource'
    ]);
  });
});
