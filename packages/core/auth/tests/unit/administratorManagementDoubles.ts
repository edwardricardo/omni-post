/**
 * @file administratorManagementDoubles.ts
 * @description The in-memory store the unit suites of the administrators' management use cases run
 *   against. Its Unit of Work restores the store as it was when the work returns an `err` or raises,
 *   as the database does, so a case asserts what is left in the store and not which calls ran.
 * @layer infrastructure
 */
import { err, ok, type Result } from "@shared/types";
import type { AdminSessionRevokeReason } from "@core/domain/repositories/AdminSessionRepository.js";
import type {
  AdminUserCreateInput,
  AdminUserUpdate,
} from "@core/domain/repositories/AdminUserRepository.js";
import type { AuditLogCreateInput } from "@core/domain/repositories/AuditLogRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { RoleDto } from "@core/domain/repositories/RoleRepository.js";
import { normalizeEmail } from "@core/domain/value-objects/EmailAddress.js";

/** The administrator who acts in every case. */
export const ACTOR_ID = "admin-actor-001";

/** The password every generated credential of these suites takes. */
export const GENERATED_PASSWORD = "fixture-generated-password-7c1d";

const FIXED_DATE = new Date("2024-01-01T00:00:00Z");

/** One session of the store. */
export interface StoredSession {
  readonly id: string;
  readonly userId: string;
  readonly isActive: boolean;
  readonly revokeReason: string | null;
}

/** What the database holds. */
interface StoreState {
  administrators: Array<AdminUserDto & { readonly passwordHash: string }>;
  sessions: StoredSession[];
  audit: AuditLogCreateInput[];
}

/** What a case seeds, and which writes of the store fail. */
export interface StoreOptions {
  readonly administrators?: readonly AdminUserDto[];
  readonly sessions?: readonly StoredSession[];
  readonly auditFailure?: Error;
  readonly sessionFailure?: Error;
  readonly commitFailure?: Error;
}

/** The store, with the doubles of the ports the use cases take. */
export type ManagementStore = ReturnType<typeof makeManagementStore>;

const ROLE_NAMES = ["SUPER_ADMIN", "ADMIN", "SUPPORT"] as const;

function makeRole(name: string): RoleDto {
  return {
    id: `role-id-${name}`,
    name,
    description: name,
    level: 1,
    isSystem: true,
    isActive: true,
  };
}

/**
 * @description Builds an administrator as the repository returns one.
 * @param overrides - The fields a case sets
 * @returns The administrator
 */
export function makeAdministrator(overrides: Partial<AdminUserDto> = {}): AdminUserDto {
  return {
    id: "admin-target-001",
    email: "target@example.com",
    name: "Target",
    role: "ADMIN",
    isActive: true,
    emailVerified: true,
    lastLoginAt: null,
    mfaEnabled: false,
    passwordHashAlgo: "argon2id",
    passwordChangedAt: FIXED_DATE,
    mustChangePassword: false,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lockReason: null,
    maxConcurrentSessions: 5,
    timezone: null,
    locale: null,
    department: null,
    team: null,
    avatarUrl: null,
    createdAt: FIXED_DATE,
    updatedAt: FIXED_DATE,
    ...overrides,
  };
}

/**
 * @description Builds an open session of an administrator.
 * @param overrides - The fields a case sets
 * @returns The session
 */
export function makeSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    id: "session-001",
    userId: "admin-target-001",
    isActive: true,
    revokeReason: null,
    ...overrides,
  };
}

/**
 * @description Builds the store and the ports over it.
 * @param options - What the store holds and which of its writes fail
 * @returns The state, read through `state()`, and one double per port
 */
export function makeManagementStore(options: StoreOptions = {}) {
  let state: StoreState = {
    administrators: (options.administrators ?? []).map((administrator) => ({
      ...administrator,
      passwordHash: "hash-of-seeded",
    })),
    sessions: [...(options.sessions ?? [])],
    audit: [],
  };

  const administrators = {
    findById: async (id: string): Promise<Result<AdminUserDto, "NOT_FOUND">> => {
      const found = state.administrators.find((row) => row.id === id);
      return found ? ok(found) : err("NOT_FOUND");
    },
    findByEmail: async (email: string): Promise<Result<AdminUserDto, "NOT_FOUND">> => {
      const found = state.administrators.find((row) => row.email === normalizeEmail(email));
      return found ? ok(found) : err("NOT_FOUND");
    },
    findByRoleId: async (roleId: string): Promise<AdminUserDto[]> =>
      state.administrators.filter((row) => `role-id-${row.role}` === roleId),
    create: async (input: AdminUserCreateInput): Promise<AdminUserDto> => {
      const created = {
        ...makeAdministrator({
          id: `admin-created-${state.administrators.length + 1}`,
          email: normalizeEmail(input.email),
          name: input.name,
          role: input.roleId.replace("role-id-", "") as AdminUserDto["role"],
          mustChangePassword: input.mustChangePassword ?? false,
        }),
        passwordHash: input.passwordHash,
      };
      state = { ...state, administrators: [...state.administrators, created] };
      return created;
    },
    update: async (id: string, data: AdminUserUpdate): Promise<AdminUserDto> => {
      const current = state.administrators.find((row) => row.id === id);
      if (current === undefined) throw new Error("No row to update");
      const { roleId, ...fields } = data;
      const updated = {
        ...current,
        ...(fields as Partial<AdminUserDto>),
        ...(roleId !== undefined && {
          role: roleId.replace("role-id-", "") as AdminUserDto["role"],
        }),
      };
      state = {
        ...state,
        administrators: state.administrators.map((row) => (row.id === id ? updated : row)),
      };
      return updated;
    },
  };

  const roles = {
    findByName: async (name: string): Promise<RoleDto | null> =>
      ROLE_NAMES.some((known) => known === name) ? makeRole(name) : null,
  };

  const sessions = {
    revokeAllForUser: async (userId: string, reason: AdminSessionRevokeReason): Promise<number> => {
      if (options.sessionFailure !== undefined) throw options.sessionFailure;
      const open = state.sessions.filter((row) => row.userId === userId && row.isActive);
      state = {
        ...state,
        sessions: state.sessions.map((row) =>
          open.includes(row) ? { ...row, isActive: false, revokeReason: reason } : row
        ),
      };
      return open.length;
    },
  };

  const auditLog = {
    create: async (input: AuditLogCreateInput): Promise<void> => {
      if (options.auditFailure !== undefined) throw options.auditFailure;
      state = { ...state, audit: [...state.audit, input] };
    },
  };

  const unitOfWork: UnitOfWork = {
    async executeInTransaction<T>(fn: () => Promise<T>): Promise<T> {
      const before = state;
      try {
        return await fn();
      } catch (error: unknown) {
        state = before;
        throw error;
      }
    },
    async executeResultInTransaction<T, E>(fn: () => Promise<Result<T, E>>): Promise<Result<T, E>> {
      const before = state;
      try {
        const outcome = await fn();
        if (!outcome.ok) state = before;
        if (outcome.ok && options.commitFailure !== undefined) throw options.commitFailure;
        return outcome;
      } catch (error: unknown) {
        state = before;
        throw error;
      }
    },
  };

  const passwordHasher = { hash: async (plaintext: string) => `hash-of-${plaintext.length}-chars` };
  const passwordGenerator = { generate: () => GENERATED_PASSWORD };

  return {
    state: (): Readonly<StoreState> => state,
    administrators,
    roles,
    sessions,
    auditLog,
    unitOfWork,
    passwordHasher,
    passwordGenerator,
  };
}
