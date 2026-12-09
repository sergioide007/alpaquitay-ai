import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * Z.ai (Zhipu GLM) provider. OpenAI-compatible Chat Completions API.
 * Default endpoint is the general PaaS API; the Coding Plan endpoint
 * (https://api.z.ai/api/coding/paas/v4) can be selected via `alpaquitay-ai.zhipu.baseUrl`.
 */
export class ZhipuProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://api.z.ai/api/paas/v4',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'zhipu', 'Z.ai (Zhipu GLM)', 'Z.ai GLM');
  }
}
