/**
 * @file TemplateABTestService.ts
 * @description A/B testing service for content templates: creation, lifecycle transitions,
 *              result queries, and test-to-template association management.
 * @layer infrastructure
 */
import type { Prisma, PrismaClient } from "@infra/prisma";
import { BaseService } from "../services/BaseService.js";
import { Result } from "@shared/types";
import type { ABTest, ABTestConfig } from "./templateTypes.js";
import { AppError } from "../lib/errors/AppError.js";

/**
 * Maps a database A/B test record to the ABTest interface.
 */
function mapToABTest(dbTest: Record<string, unknown>): ABTest {
  const t = dbTest as {
    id: string;
    name: string;
    description: string;
    templateId: string;
    config: ABTest["config"];
    status: ABTest["status"];
    startDate: Date;
    endDate: Date;
    createdAt: Date;
    updatedAt: Date;
  };
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    templateId: t.templateId,
    config: t.config,
    status: t.status,
    startDate: t.startDate,
    endDate: t.endDate,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** Creates, lists, starts and stops the A/B tests of the caller's Organization's templates. */
export class TemplateABTestService extends BaseService {
  constructor(private readonly prisma: PrismaClient) {
    super("TemplateABTestService");
  }

  /**
   * Whether the caller's Organization has this A/B test in this project. A test names no
   * account, so the tenant guard covers the read of its template and not a read of the test.
   */
  private async ownsTest(projectId: string, testId: string): Promise<boolean> {
    const test = await this.prisma.aBTest.findFirst({
      where: { id: testId, template: { projectId, deletedAt: null } },
      select: { templateId: true },
    });
    if (test === null) return false;

    const template = await this.prisma.template.findFirst({
      where: { id: test.templateId, projectId, deletedAt: null },
      select: { id: true },
    });
    return template !== null;
  }

  /**
   * @method getABTests
   * @description Lists the A/B tests of a project of the caller's Organization, newest first.
   * @param projectId - Project that owns the tested templates
   * @param status - Only the tests in this status
   * @returns The tests; an empty list when the Organization has no such project
   */
  async getABTests(
    projectId: string,
    status?: ABTest["status"]
  ): Promise<Result<ABTest[], string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getABTests",
        metadata: { projectId, status },
      },
      async () => {
        const project = await this.prisma.project.findFirst({
          where: { id: projectId, deletedAt: null },
          select: { id: true },
        });
        if (project === null) return [];

        const where: Prisma.ABTestWhereInput = {
          template: {
            projectId,
            deletedAt: null,
          },
        };

        if (status) {
          where.status = status;
        }

        const tests = await this.prisma.aBTest.findMany({
          where,
          orderBy: { createdAt: "desc" },
          include: {
            template: true,
          },
        });

        return tests.map(mapToABTest);
      }
    );
  }

  /**
   * @method createABTest
   * @description Creates a draft A/B test of a template of the project.
   * @param projectId - Project that owns the template
   * @param testData - The test's name, template, configuration and optional description
   * @returns The test, or the error message when the project has no such template
   */
  async createABTest(
    projectId: string,
    testData: {
      name: string;
      description?: string;
      templateId: string;
      config: ABTestConfig;
    }
  ): Promise<Result<ABTest, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "createABTest",
        metadata: { projectId, testName: testData.name, templateId: testData.templateId },
      },
      async () => {
        // Validate template exists
        const template = await this.prisma.template.findFirst({
          where: {
            id: testData.templateId,
            projectId,
            deletedAt: null,
          },
        });

        if (!template) {
          throw AppError.notFound("Template");
        }

        const test = await this.prisma.aBTest.create({
          data: {
            name: testData.name,
            ...(testData.description !== undefined && { description: testData.description }),
            templateId: testData.templateId,
            config: testData.config as unknown as Prisma.InputJsonValue,
            status: "DRAFT",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          include: {
            template: true,
          },
        });

        return mapToABTest(test);
      }
    );
  }

  /**
   * @method startABTest
   * @description Sets an A/B test of the caller's Organization running from now.
   * @param projectId - Project that owns the tested template
   * @param testId - The test
   * @returns The test, or null when the Organization has no such test in the project
   */
  async startABTest(projectId: string, testId: string): Promise<Result<ABTest | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "startABTest",
        metadata: { projectId, testId },
      },
      async () => {
        if (!(await this.ownsTest(projectId, testId))) return null;

        const updatedTest = await this.prisma.aBTest.update({
          where: { id: testId },
          data: {
            status: "RUNNING",
            startDate: new Date(),
            updatedAt: new Date(),
          },
          include: {
            template: true,
          },
        });

        return mapToABTest(updatedTest);
      }
    );
  }

  /**
   * @method stopABTest
   * @description Stops an A/B test of the caller's Organization now.
   * @param projectId - Project that owns the tested template
   * @param testId - The test
   * @returns The test, or null when the Organization has no such test in the project
   */
  async stopABTest(projectId: string, testId: string): Promise<Result<ABTest | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "stopABTest",
        metadata: { projectId, testId },
      },
      async () => {
        if (!(await this.ownsTest(projectId, testId))) return null;

        const updatedTest = await this.prisma.aBTest.update({
          where: { id: testId },
          data: {
            status: "STOPPED",
            endDate: new Date(),
            updatedAt: new Date(),
          },
          include: {
            template: true,
          },
        });

        return mapToABTest(updatedTest);
      }
    );
  }
}
