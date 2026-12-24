/**
 * @file authTypes.ts
 * @description The signed-in user a request carries, as the routes that declare `request.user`
 *              read it.
 * @layer infrastructure
 */

import type { AdminRoleKind } from "@core/domain/repositories/ReadModelDtos.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: AdminRoleKind;
  isActive: boolean;
  emailVerified: boolean;
  lastLoginAt: Date | null;
  mfaEnabled: boolean;
  projectId?: string;
  accountId?: string;
  createdAt?: Date;
}
