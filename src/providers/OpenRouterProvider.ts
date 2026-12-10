import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * OpenRouter provider (openrouter.ai). OpenAI-compatible Chat Completions;
 * the `:free` model variants ride the free tier with daily rate limits.
 */
export class OpenRouterProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://openrouter.ai/api/v1',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'openrouter', 'OpenRouter', 'OpenRouter');
  }
}
