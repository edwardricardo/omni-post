/**
 * @file client.ts
 * @description Facade for the client app's API surface. Composes 6 per-domain
 *              clients (Accounts, Projects, Posts, Providers, Saga, Uploads)
 *              and exposes a single `apiClient` instance with a flat method
 *              shape — callers call `apiClient.getPosts()` without knowing
 *              the underlying split.
 *              All requests route through the Next.js proxy (`/api/backend`)
 *              so authentication is handled via httpOnly cookies — no tokens
 *              in browser storage.
 * @layer infrastructure
 */

import type { ApiResponse, PaginatedResponse, Post, Project, UpdatePostRequest } from "./types";

import { AccountsClient } from "./clients/accountsClient";
import {
  PostsClient,
  type ListPostsParams,
  type ArchiveBatchResponse,
  type DuplicateBatchResponse,
  type HardDeleteBatchResponse,
} from "./clients/postsClient";
import { ProjectsClient } from "./clients/projectsClient";
import { ProvidersClient, type ProvidersListResponse } from "./clients/providersClient";
import { PROXY_BASE } from "./clients/request";
import {
  SagaClient,
  type StartPostPublishingSagaInput,
  type StartPostPublishingSagaResponse,
  type SagaStatusDetails,
} from "./clients/sagaClient";
import { UploadsClient, type UploadResult, type UploadType } from "./clients/uploadsClient";

/**
 * @class ApiClient
 * @description Facade that composes per-domain HTTP clients and re-exposes
 *              their methods as a flat surface. Stateless — each method
 *              builds a fresh `fetch` request through the proxy. Constructed
 *              once and exported as the `apiClient` singleton.
 */
class ApiClient {
  private readonly accounts: AccountsClient;
  private readonly projects: ProjectsClient;
  private readonly posts: PostsClient;
  private readonly providers: ProvidersClient;
  private readonly saga: SagaClient;
  private readonly uploads: UploadsClient;

  constructor(baseUrl: string = PROXY_BASE) {
    this.accounts = new AccountsClient(baseUrl);
    this.projects = new ProjectsClient(baseUrl);
    this.posts = new PostsClient(baseUrl);
    this.providers = new ProvidersClient(baseUrl);
    this.saga = new SagaClient(baseUrl);
    this.uploads = new UploadsClient(baseUrl);
  }

  // Accounts
  getAccountProjects(accountId: string): Promise<Project[]> {
    return this.accounts.getAccountProjects(accountId);
  }

  // Projects
  getProjects(): Promise<PaginatedResponse<Project>> {
    return this.projects.getProjects();
  }

  // Posts
  getPosts(params?: ListPostsParams): Promise<PaginatedResponse<Post>> {
    return this.posts.getPosts(params);
  }

  getPost(id: string): Promise<ApiResponse<Post>> {
    return this.posts.getPost(id);
  }

  updatePost(id: string, data: UpdatePostRequest): Promise<ApiResponse<Post>> {
    return this.posts.updatePost(id, data);
  }

  deletePost(id: string): Promise<ApiResponse<void>> {
    return this.posts.deletePost(id);
  }

  archivePostsBatch(postIds: string[]): Promise<ApiResponse<ArchiveBatchResponse>> {
    return this.posts.archivePostsBatch(postIds);
  }

  hardDeletePostsBatch(postIds: string[]): Promise<ApiResponse<HardDeleteBatchResponse>> {
    return this.posts.hardDeletePostsBatch(postIds);
  }

  duplicatePostsBatch(postIds: string[]): Promise<ApiResponse<DuplicateBatchResponse>> {
    return this.posts.duplicatePostsBatch(postIds);
  }

  // Providers
  getProviders(): Promise<ProvidersListResponse> {
    return this.providers.getProviders();
  }

  // Saga (post-publishing) — drives create / schedule / publish-now
  startPostPublishingSaga(
    input: StartPostPublishingSagaInput
  ): Promise<ApiResponse<StartPostPublishingSagaResponse>> {
    return this.saga.startPostPublishingSaga(input);
  }

  getSagaStatus(sagaId: string): Promise<ApiResponse<SagaStatusDetails>> {
    return this.saga.getSagaStatus(sagaId);
  }

  // Uploads
  uploadFile(file: File, type: UploadType = "image"): Promise<ApiResponse<UploadResult>> {
    return this.uploads.uploadFile(file, type);
  }
}

export const apiClient = new ApiClient();
