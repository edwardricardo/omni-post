/**
 * @file Project.ts
 * @description Domain entity representing a project that organizes posts and channels, with crisis mode support and locale configuration.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { AggregateRoot } from "../aggregates/AggregateRoot.js";
import { type EntityProps } from "./Entity.js";
import { ProjectId, AccountId, ChannelId, PostId } from "../value-objects/EntityId.js";
import { type ContentLocale, CONTENT_LOCALES } from "../value-objects/Content.js";
import { InvalidValueError } from "../errors/index.js";
import { CrisisModeEntered, CrisisModeExited } from "../events/ProjectEvents.js";

/**
 * Crisis mode history entry
 */
export interface CrisisModeEntry {
  reason: string;
  startedAt: Date;
  endedAt?: Date;
}

/**
 * Project construction properties
 */
export interface ProjectProps extends EntityProps {
  accountId: AccountId;
  name: string;
  locale?: ContentLocale;
  description?: string;
  channelIds?: ChannelId[];
  postIds?: PostId[];
  isInCrisisMode?: boolean;
  crisisStartedAt?: Date;
  crisisReason?: string;
  crisisModeHistory?: CrisisModeEntry[];
}

/**
 * Project creation input
 */
export interface CreateProjectInput {
  accountId: AccountId;
  name: string;
  locale?: ContentLocale;
  description?: string;
}

/**
 * Project statistics
 */
export interface ProjectStats {
  channelCount: number;
  postCount: number;
  draftCount: number;
  scheduledCount: number;
  publishedCount: number;
}

/**
 * Project - Domain entity representing a content project
 *
 * Invariants:
 * - Name cannot be empty
 * - Name must be unique within an account (enforced at repository level)
 * - Locale must be a valid supported locale
 *
 * @example
 * const result = Project.create({
 *   accountId: accountId,
 *   name: 'Marketing Campaign Q1',
 *   locale: 'en'
 * });
 */
export class Project extends AggregateRoot<ProjectId> {
  private readonly _accountId: AccountId;
  private _name: string;
  private _locale: ContentLocale;
  private _description: string | undefined;
  private readonly _channelIds: ChannelId[];
  private readonly _postIds: PostId[];

  // Stats (these are maintained by the aggregate/repository)
  private _draftCount: number;
  private _scheduledCount: number;
  private _publishedCount: number;

  // Crisis Mode
  private _isInCrisisMode: boolean;
  private _crisisStartedAt: Date | undefined;
  private _crisisReason: string | undefined;
  private _crisisModeHistory: CrisisModeEntry[];

  private constructor(id: ProjectId, props: ProjectProps) {
    super(id, props.createdAt);
    this._accountId = props.accountId;
    this._name = props.name;
    this._locale = props.locale ?? "en";
    this._description = props.description;
    this._channelIds = props.channelIds ?? [];
    this._postIds = props.postIds ?? [];
    this._draftCount = 0;
    this._scheduledCount = 0;
    this._publishedCount = 0;

    // Crisis mode initialization
    this._isInCrisisMode = props.isInCrisisMode ?? false;
    this._crisisStartedAt = props.crisisStartedAt;
    this._crisisReason = props.crisisReason;
    this._crisisModeHistory = props.crisisModeHistory ?? [];

    if (props.updatedAt) {
      this._updatedAt = props.updatedAt;
    }
  }

  /**
   * @method create
   * @description Builds a new project with a fresh id after checking that the trimmed name is not
   *   blank and at most 100 characters and that the locale, en by default, is a content locale.
   * @param input - The project's account, name, and optional locale and description
   * @returns The new Project, or InvalidValueError for the name or the locale
   */
  static create(input: CreateProjectInput): Result<Project, InvalidValueError> {
    // Validate name
    if (!input.name || input.name.trim().length === 0) {
      return err(new InvalidValueError("name", input.name, "Project name cannot be empty"));
    }

    if (input.name.trim().length > 100) {
      return err(
        new InvalidValueError("name", input.name, "Project name cannot exceed 100 characters")
      );
    }

    // Validate locale
    const locale = input.locale ?? "en";
    if (!CONTENT_LOCALES.includes(locale)) {
      return err(
        new InvalidValueError(
          "locale",
          locale,
          `Invalid locale. Valid locales: ${CONTENT_LOCALES.join(", ")}`
        )
      );
    }

    const trimmedDescription = input.description?.trim();
    return ok(
      new Project(ProjectId.generate(), {
        accountId: input.accountId,
        name: input.name.trim(),
        locale,
        ...(trimmedDescription !== undefined &&
          trimmedDescription.length > 0 && { description: trimmedDescription }),
      })
    );
  }

  /**
   * @method reconstitute
   * @description Rebuilds a project from its persisted state, with its post counts by status.
   * @param id - Identifier of the persisted project
   * @param props - The stored fields of the project and its draft, scheduled and published counts
   * @returns The reconstituted Project
   */
  static reconstitute(
    id: ProjectId,
    props: ProjectProps & {
      draftCount?: number;
      scheduledCount?: number;
      publishedCount?: number;
    }
  ): Project {
    const project = new Project(id, props);
    project._draftCount = props.draftCount ?? 0;
    project._scheduledCount = props.scheduledCount ?? 0;
    project._publishedCount = props.publishedCount ?? 0;
    return project;
  }

  // Getters

  get accountId(): AccountId {
    return this._accountId;
  }

  get name(): string {
    return this._name;
  }

  get locale(): ContentLocale {
    return this._locale;
  }

  /**
   * Get project statistics
   */
  get stats(): ProjectStats {
    return {
      channelCount: this._channelIds.length,
      postCount: this._postIds.length,
      draftCount: this._draftCount,
      scheduledCount: this._scheduledCount,
      publishedCount: this._publishedCount,
    };
  }

  // Crisis Mode Getters

  /**
   * Check if project is currently in crisis mode
   */
  get isInCrisisMode(): boolean {
    return this._isInCrisisMode;
  }

  /**
   * Get the time when crisis mode started
   */
  get crisisStartedAt(): Date | undefined {
    return this._crisisStartedAt ? new Date(this._crisisStartedAt.getTime()) : undefined;
  }

  /**
   * Get the reason for crisis mode
   */
  get crisisReason(): string | undefined {
    return this._crisisReason;
  }

  /**
   * Get crisis mode history
   */
  get crisisModeHistory(): readonly CrisisModeEntry[] {
    return [...this._crisisModeHistory];
  }

  /**
   * Get crisis duration in milliseconds (if in crisis mode)
   */
  get crisisDurationMs(): number | undefined {
    if (!this._isInCrisisMode || !this._crisisStartedAt) {
      return undefined;
    }
    return Date.now() - this._crisisStartedAt.getTime();
  }

  // Domain behavior

  /**
   * @method updateName
   * @description Renames the project to the trimmed name.
   * @param newName - The new name, not blank and at most 100 characters once trimmed
   * @returns Ok once renamed, or InvalidValueError when the name is blank or too long
   */
  updateName(newName: string): Result<void, InvalidValueError> {
    if (!newName || newName.trim().length === 0) {
      return err(new InvalidValueError("name", newName, "Project name cannot be empty"));
    }

    if (newName.trim().length > 100) {
      return err(
        new InvalidValueError("name", newName, "Project name cannot exceed 100 characters")
      );
    }

    this._name = newName.trim();
    this.markUpdated();

    return ok(undefined);
  }

  /**
   * @method updateDescription
   * @description Replaces the description with its trimmed value, or clears it when given
   *   undefined.
   * @param description - The new description
   */
  updateDescription(description: string | undefined): void {
    this._description = description?.trim();
    this.markUpdated();
  }

  // Crisis Mode Methods

  /**
   * @method enterCrisisMode
   * @description Enter crisis mode - pauses all scheduled posts
   * @param reason The reason for entering crisis mode
   * @returns true if entered, false if already in crisis mode
   */
  enterCrisisMode(reason: string): boolean {
    if (this._isInCrisisMode) {
      return false; // Already in crisis mode
    }

    const now = new Date();
    this._isInCrisisMode = true;
    this._crisisStartedAt = now;
    this._crisisReason = reason;

    // Add to history
    this._crisisModeHistory.push({
      reason,
      startedAt: now,
    });

    // Emit domain event
    this.addDomainEvent(new CrisisModeEntered(this._id.value, reason, now));

    this.markUpdated();
    return true;
  }

  /**
   * @method exitCrisisMode
   * @description Exit crisis mode - allows scheduled posts to resume
   * @returns true if exited, false if not in crisis mode
   */
  exitCrisisMode(): boolean {
    if (!this._isInCrisisMode || !this._crisisStartedAt) {
      return false; // Not in crisis mode
    }

    const now = new Date();
    const startedAt = this._crisisStartedAt;
    const reason = this._crisisReason ?? "Unknown";
    const durationMs = now.getTime() - startedAt.getTime();

    // Update the last history entry with end time
    const lastEntry = this._crisisModeHistory[this._crisisModeHistory.length - 1];
    if (lastEntry) {
      lastEntry.endedAt = now;
    }

    // Clear crisis state
    this._isInCrisisMode = false;
    this._crisisStartedAt = undefined;
    this._crisisReason = undefined;

    // Emit domain event
    this.addDomainEvent(new CrisisModeExited(this._id.value, reason, startedAt, now, durationMs));

    this.markUpdated();
    return true;
  }

  /**
   * @method toJSON
   * @description Serialises the project to primitives, its stats and crisis history included.
   * @returns Plain object of the project's state
   */
  toJSON(): Record<string, unknown> {
    return {
      id: this._id.toString(),
      accountId: this._accountId.toString(),
      name: this._name,
      locale: this._locale,
      ...(this._description && { description: this._description }),
      channelIds: this._channelIds.map((id) => id.toString()),
      postIds: this._postIds.map((id) => id.toString()),
      stats: this.stats,
      isInCrisisMode: this._isInCrisisMode,
      ...(this._crisisStartedAt && { crisisStartedAt: this._crisisStartedAt.toISOString() }),
      ...(this._crisisReason && { crisisReason: this._crisisReason }),
      crisisModeHistory: this._crisisModeHistory.map((entry) => ({
        reason: entry.reason,
        startedAt: entry.startedAt.toISOString(),
        ...(entry.endedAt && { endedAt: entry.endedAt.toISOString() }),
      })),
      createdAt: this._createdAt.toISOString(),
      updatedAt: this._updatedAt.toISOString(),
    };
  }
}
