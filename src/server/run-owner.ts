// What a Run belongs to: a Work Item, whose Run is in a Bucket.

export type RunOwner = { workItemId: number };

/** A Run's owner as its row holds it. */
export type OwnerColumns = { workItemId: number };

/** Selects a Run's OwnerColumns from `run` (or the table aliased `alias`). */
export const ownerColumns = (alias?: string) => `${alias ? `${alias}.` : ""}work_item_id AS workItemId`;

/** The owner the row's columns hold. */
export const ownerOf = ({ workItemId }: OwnerColumns): RunOwner => ({ workItemId });

/** The row as it reads with its owner. */
export const withOwner = <T extends OwnerColumns>(row: T): T => row;

/** Names the owner uniquely, as in its Sticky Notification's tag. */
export const ownerKey = (owner: RunOwner) => `work-item-${owner.workItemId}`;

/** An SQL condition, and its parameters, matching rows of `owner` in a table with the owner columns. */
export const ownerWhere = (owner: RunOwner): [string, number] => ["work_item_id = ?", owner.workItemId];
