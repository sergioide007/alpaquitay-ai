import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * Moonshot AI Kimi provider. OpenAI-compatible Chat Completions API
 * (https://platform.moonshot.ai/docs/api/chat); the key comes from the Moonshot console.
 */
export class KimiProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://api.moonshot.ai/v1',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'kimi', 'Moonshot Kimi', 'Kimi');
  }
}
