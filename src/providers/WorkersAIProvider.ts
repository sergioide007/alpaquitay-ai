import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * Cloudflare Workers AI provider. OpenAI-compatible endpoint scoped to an account:
 * https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1 — put the full
 * base URL (with your account id) in `alpaquitay-ai.workers-ai.baseUrl`.
 * Free tier: 10,000 neurons/day.
 */
export class WorkersAIProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'workers-ai', 'Cloudflare Workers AI', 'Workers AI');
  }
}
