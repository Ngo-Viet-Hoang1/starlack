import { z } from 'zod';

const uuid = z.uuid();
const channelName = z.string().trim().min(2).max(100);
const channelDescription = z.string().trim().max(500);

export const createChannelSchema = z.strictObject({
  type: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),
  name: channelName,
  description: channelDescription.optional(),
  memberIds: z.array(uuid).max(50).default([]),
});
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const directChannelSchema = z.strictObject({
  userId: uuid,
});
export type DirectChannelInput = z.infer<typeof directChannelSchema>;

export const updateChannelSchema = z
  .strictObject({
    name: channelName.optional(),
    description: channelDescription.nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined, {
    message: 'At least one field is required',
  });
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export const addMembersSchema = z.strictObject({
  userIds: z.array(uuid).min(1).max(50),
});
export type AddMembersInput = z.infer<typeof addMembersSchema>;

export const updateMemberRoleSchema = z.strictObject({
  role: z.enum(['ADMIN', 'MEMBER']),
});
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;

export const transferOwnershipSchema = z.strictObject({
  userId: uuid,
});
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;

export const markReadSchema = z
  .strictObject({
    lastReadMessageId: uuid.optional(),
  })
  .optional()
  .default({});
export type MarkReadInput = z.infer<typeof markReadSchema>;
