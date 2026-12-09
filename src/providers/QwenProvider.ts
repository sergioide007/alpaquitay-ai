import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * Alibaba Cloud Model Studio (DashScope) provider.
 * Speaks the OpenAI-compatible Chat Completions API; the API key is region-scoped
 * (Singapore / international scope by default via dashscope-intl).
 */
export class QwenProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'qwen', 'Alibaba Qwen (Model Studio)', 'Qwen (Model Studio)');
  }
}
