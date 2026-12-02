import { describe, expect, it } from 'vitest';
import {
  inferRemoteModelCapabilities,
  inferRemoteModelKind,
  resolveModelsListEndpoint
} from './settings-manager.js';

describe('settings-manager remote model helpers', () => {
  it('resolves /models endpoints across OpenAI-compatible and DashScope URLs', () => {
    expect(resolveModelsListEndpoint('https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/models'
    );
    expect(resolveModelsListEndpoint('https://api.openai.com/v1/chat/completions')).toBe(
      'https://api.openai.com/v1/models'
    );
    expect(resolveModelsListEndpoint('https://dashscope.aliyuncs.com/api/v1')).toBe(
      'https://dashscope.aliyuncs.com/compatible-mode/v1/models'
    );
    expect(resolveModelsListEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(
      'https://dashscope.aliyuncs.com/compatible-mode/v1/models'
    );
  });

  it('infers model kind and multimodal/reasoning capabilities cleanly', () => {
    expect(inferRemoteModelKind('qwen3.7-text-embedding-flash')).toBe('embedding');
    expect(inferRemoteModelKind('Qwen/Qwen3-Reranker-4B')).toBe('rerank');
    expect(inferRemoteModelKind('qwen-vl-max')).toBe('chat');

    expect(inferRemoteModelCapabilities('qwen-vl-max', 'chat')).toEqual(['vision']);
    expect(inferRemoteModelCapabilities('deepseek-reasoner', 'chat')).toEqual(['reasoning']);
    expect(inferRemoteModelCapabilities('qvq-max', 'chat')).toEqual(['vision', 'reasoning']);
    expect(inferRemoteModelCapabilities('qwen3-vl-embedding', 'embedding')).toEqual([]);
  });
});
