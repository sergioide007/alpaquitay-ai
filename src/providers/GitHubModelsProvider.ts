import { OpenAICompatibleProvider } from './OpenAICompatibleProvider';

/**
 * GitHub Models provider (models.github.ai). OpenAI-compatible inference endpoint;
 * authenticates with a GitHub PAT. Free tier is rate-limited per model.
 */
export class GitHubModelsProvider extends OpenAICompatibleProvider {
  constructor(
    apiKey: string,
    model: string,
    baseUrl = 'https://models.github.ai/inference',
    timeout = 120000
  ) {
    super(apiKey, model, baseUrl, timeout, 'github-models', 'GitHub Models', 'GitHub Models');
  }
}
