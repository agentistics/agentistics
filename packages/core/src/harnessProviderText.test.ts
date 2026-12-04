import { describe, expect, test } from 'bun:test'
import { harnessProviderTextIsKey } from './harnessProviderText'

describe('provider text credential guard', () => {
  test('accepts ordinary names (sk- only at a token boundary)', () => {
    for (const value of ['task-runner', 'desk-proxy', 'Disk-cache', 'risk_model', 'LiteLLM', 'OmniRoute', 'custom:litellm', 'opencode-server/big-pickle']) {
      expect({ value, key: harnessProviderTextIsKey(value) }).toEqual({ value, key: false })
    }
  })
  test('accepts public model paths, including provider/Org/Model forms (QA r5+r6: 17 models.dev forms were refused)', () => {
    for (const value of [
      'provider/Qwen/Qwen3-Embedding-8B',
      'inferenceapis/Qwen/Qwen3.8-Flash',
      'thinkingmachines/Qwen/Qwen3.5-9B-Base',
      'thinkingmachines/Qwen/Qwen3.8-27B:peft:262144',
      'thinkingmachines/Qwen/Qwen3.5-397B-A17B:peft:262144',
      'trustedtokens/Qwen/Qwen3.6-35B-A3B-FP8',
      'stepping-stone/opendatalab/MinerU2.5-2509-1.2B',
      'huggingface/LiquidAI/LFM2.5-24B-A2B',
      'anthropic/claude-sonnet-4.6',
      'accounts/fireworks/models/qwen3-235b-a22b',
      'meta-llama/llama-3.3-70b-instruct:free',
    ]) expect({ value, key: harnessProviderTextIsKey(value) }).toEqual({ value, key: false })
  })
  test('rejects embedded credentials', () => {
    for (const value of [
      'prod sk-proj-Ab1-abcdefgh1234567890',
      'sk-' + 'a1B2'.repeat(8),
      'meu proxy sk-or-v1-' + '0f'.repeat(32),
      'name_sk-live-abc',
      'x-ghp_' + 'A1'.repeat(18),
      'prod AKIA1234567890ABCDEF backup',
      'prod 550e8400-e29b-41d4-a716-446655440000 proxy',
      'prod ABcd1234EFgh5678/JKlm9012NOpq3456 proxy',
      'provider/Qwen/aB3dE5fG7hJ9kL1mN',
      'f0'.repeat(32),
    ]) expect({ value, key: harnessProviderTextIsKey(value) }).toEqual({ value, key: true })
  })
})
