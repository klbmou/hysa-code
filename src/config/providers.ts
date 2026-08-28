export const PROVIDER_PRIORITY: Record<string, number> = {
  ninerouter: 1,
  openai_router: 0,
  anthropic_proxy: 0,
};

export const HARD_CODED_FALLBACK_ENDPOINTS: Record<string, string> = {
  openai_router: 'https://api.openai.com/v1',
  ninerouter: 'https://api.kluster.ai/v1',
  anthropic_proxy: 'https://api.anthropic.com/v1',
};

export const HARD_CODED_FALLBACK_MODELS: Record<string, string> = {
  openai_router: 'gpt-3.5-turbo',
  ninerouter: 'klusterai/Meta-Llama-3.1-8B-Instruct-Turbo',
  anthropic_proxy: 'claude-3-haiku-20240307',
};

export const HARD_CODED_FALLBACK_API_KEYS: Record<string, string> = {
  openai_router: process.env.OPENAI_API_KEY || '',
  ninerouter: process.env.NINEROUTER_API_KEY || process.env.KLUSTER_API_KEY || '',
  anthropic_proxy: process.env.ANTHROPIC_API_KEY || '',
};

export function getHardCodedFallbackUrl(provider: string): string | null {
  return HARD_CODED_FALLBACK_ENDPOINTS[provider] || null;
}

export function getHardCodedFallbackModel(provider: string): string | null {
  return HARD_CODED_FALLBACK_MODELS[provider] || null;
}

export function getHardCodedFallbackApiKey(provider: string): string | null {
  return HARD_CODED_FALLBACK_API_KEYS[provider] || null;
}
