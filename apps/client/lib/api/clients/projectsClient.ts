/**
 * @file projectsClient.ts
 * @description Projects domain client. Lists the `Project` aggregates the
 *              current user can access.
 * @layer infrastructure
 */

import type { PaginatedResponse, Project } from "../types";
import { request } from "./request";

/**
 * @class ProjectsClient
 * @description Client for `/projects` endpoints.
 */
export class ProjectsClient {
  constructor(private readonly baseUrl: string) {}

  /**
   * @method getProjects
   * @description Lists all projects accessible to the current user.
   * @returns Paginated list of projects
   */
  async getProjects(): Promise<PaginatedResponse<Project>> {
    return request<PaginatedResponse<Project>>(this.baseUrl, "/projects");
  }
}
