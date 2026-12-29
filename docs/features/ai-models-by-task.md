# AI models by task

**Owner:** Maintainers
**Read on:** 2026-12-28, in the official documentation of each provider. It is read again whenever a model comes out or leaves.

Which model can do each task of the product. For each task the Member sees only the models that can do it and, when none can, the reason. The plan row AI-MODELS-BY-TASK says how the product uses this table; the code has no such table yet.

Every line was read on the date above, in the pages of its provider listed at the end. Only stable models that each provider presents as current are listed. Previews, betas and models of restricted access are left out, and so are the models with an announced end (last section). "Text only" means that no page of the provider presents translation as a capability of that model: it is its general ability with text.

## The table

| Provider   | Model                                                                                            | Write | Search the web            | Read images              | Create images  | Create video | Translate                         |
| ---------- | ------------------------------------------------------------------------------------------------ | ----- | ------------------------- | ------------------------ | -------------- | ------------ | --------------------------------- |
| OpenAI     | `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`                                    | Yes   | Yes, in the Responses API | Yes                      | Through a tool | No           | Text only                         |
| OpenAI     | `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.5-flare` | No    | Not stated                | Only as input of an edit | Yes            | No           | No                                |
| Anthropic  | `claude-fable-5-2`, `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`                   | Yes   | Yes                       | Yes                      | No             | No           | Yes                               |
| Google     | `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-3.8-flash`                      | Yes   | Yes                       | Yes                      | No             | No           | Text only                         |
| Google     | `gemini-helium`                                                                                  | Yes   | Yes                       | Yes                      | No             | No           | Named as a use                    |
| Google     | `gemini-3.5-flash-lite`                                                                          | Yes   | Yes                       | Yes                      | No             | No           | Yes                               |
| Google     | `gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-3-pro-image`, `gemini-3.1-flash-image` | No    | Yes                       | Yes                      | Yes            | No           | Not stated                        |
| Google     | `gemini-3.1-flash-lite-image`                                                                    | No    | No                        | Yes                      | Yes            | No           | Not stated                        |
| Google     | `gemini-omni-1.2-flash`                                                                          | No    | No                        | Yes                      | No             | Yes          | Not stated                        |
| Google     | `veo-3.1-generate-001`, `veo-3.1-fast-generate-001` (Vertex AI only)                             | No    | Not stated                | Only as input of a video | No             | Yes          | No                                |
| Google     | `general/translation-llm` (Vertex AI only)                                                       | No    | Not stated                | Not stated               | Not stated     | Not stated   | Yes, it is the only thing it does |
| Perplexity | `perplexity/sonar`, `perplexity/hydra-1-flash`                                                   | Yes   | Yes, in the Agent API     | Not stated               | No             | No           | Not stated                        |

A model that draws or films and also answers with text is written as "No" under Write, because its page presents it for images or video.

What follows from the table:

- **Create images:** OpenAI and Google. Neither Anthropic nor Perplexity has a model of its own that does it.
- **Create video:** Google only. OpenAI ended its video interface on 2026-09-24 with no replacement.
- **Perplexity** also routes calls to models of other companies. The product uses only its own ones, by decision of the Product Owner on 2026-12-28.
- **Gemini with Google Search** can search and is not offered as a search model of the trend radar, by the same decision.

## Without the provider keeping a copy

What other people write goes only to a provider under a zero-retention agreement. Each provider leaves something out of it:

- **OpenAI:** by approval only. The Responses API and the images are covered; files, batches and stored conversations are not. An image that is flagged is kept even so.
- **Anthropic:** the Fable and Mythos models are not available under it unless Anthropic authorizes them expressly, and Opus 5.6 only to an organization that qualifies; a platform with customers of its own also accepts terms apart. Its search tool is covered only in its first version, or in the later ones with their dynamic filtering turned off.
- **Google:** the Gemini API does not guarantee it and Vertex AI is the way. Grounding with Google Search keeps data on both, and cannot be turned off.
- **Perplexity:** by written agreement, and not for every model. No page says whether its own models are covered.

## Models that leave

| Provider   | Model                                                                      | End                                        |
| ---------- | -------------------------------------------------------------------------- | ------------------------------------------ |
| OpenAI     | `gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini`                         | 2027-01-14                                 |
| Anthropic  | `claude-opus-4-5-20251101`                                                 | 2027-01-22                                 |
| Google     | `gemini-3.6-flash`, `gemini-3.7-flash`                                     | 2027-01-28, on Vertex AI                   |
| OpenAI     | `gpt-image-2`                                                              | 2027-02-10                                 |
| Google     | `gemini-2.5-flash-image`                                                   | 2027-03-15                                 |
| OpenAI     | `gpt-5.1`, `gpt-5.4-nano`, `gpt-5.3-codex`                                 | 2027-04-01                                 |
| Google     | `gemini-3.1-flash-lite`                                                    | 2027-05-07                                 |
| Perplexity | Sonar Chat Completions, an interface: the model `perplexity/sonar` goes on | Ended on 2026-09-27; the Agent API follows |

## Sources

- OpenAI: [models](https://developers.openai.com/api/docs/models/all), [web search](https://developers.openai.com/api/docs/guides/tools-web-search), [images](https://developers.openai.com/api/docs/guides/tools-image-generation), [video](https://developers.openai.com/api/docs/guides/video-generation), [models that leave](https://developers.openai.com/api/docs/deprecations), [data](https://developers.openai.com/api/docs/guides/your-data)
- Anthropic: [models](https://platform.claude.com/docs/en/models/overview), [web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool), [images](https://platform.claude.com/docs/en/build-with-claude/vision), [languages](https://platform.claude.com/docs/en/build-with-claude/multilingual-support), [models that leave](https://platform.claude.com/docs/en/about-claude/model-deprecations), [data](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)
- Google: [choosing a model](https://aistudio.google.com/docs/choosing-a-model), [models that leave](https://aistudio.google.com/docs/deprecations), [versions on Vertex AI](https://docs.cloud.google.com/gemini/platform/models/model-versions), [translation](https://docs.cloud.google.com/gemini/platform/models/translate/translate-text), [data on the Gemini API](https://aistudio.google.com/docs/zdr), [data on Vertex AI](https://docs.cloud.google.com/gemini/platform/resources/zero-data-retention)
- Perplexity: [models](https://docs.perplexity.ai/docs/agent-api/models), [web search](https://docs.perplexity.ai/docs/agent-api/tools/web-search), [the end of Sonar](https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview), [data](https://docs.perplexity.ai/docs/resources/privacy-security)
