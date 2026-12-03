import { z } from 'zod';

export const UserRoleSchema = z.enum(['admin', 'support']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const AuthStatusSchema = z.object({
  authRequired: z.boolean(),
  authenticated: z.boolean(),
  username: z.string().nullable().default(null),
  role: UserRoleSchema.nullable().default(null),
  displayName: z.string().nullable().default(null)
});
export type AuthStatus = z.infer<typeof AuthStatusSchema>;

export const LoginInputSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(64, '账号过长'),
  password: z.string().min(1, '请输入密码').max(128, '密码过长')
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(128),
  newPassword: z.string().min(6, '新密码至少 6 位').max(128, '新密码不能超过 128 位')
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export const AdminUserSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().default(''),
  role: UserRoleSchema,
  disabled: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

export const CreateAdminUserInputSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '登录账号至少 2 个字符')
    .max(32, '登录账号不能超过 32 个字符')
    .regex(/^[A-Za-z0-9._-]+$/, '登录账号仅支持字母、数字、点、下划线和中划线'),
  displayName: z.string().trim().max(40, '备注名称不能超过 40 个字符').default(''),
  password: z.string().min(6, '初始密码至少 6 位').max(128, '密码不能超过 128 位'),
  role: UserRoleSchema.default('support')
});
export type CreateAdminUserInput = z.infer<typeof CreateAdminUserInputSchema>;

export const UpdateAdminUserInputSchema = z.object({
  displayName: z.string().trim().max(40, '备注名称不能超过 40 个字符').optional(),
  role: UserRoleSchema.optional(),
  disabled: z.boolean().optional(),
  newPassword: z
    .string()
    .min(6, '新密码至少 6 位')
    .max(128, '新密码不能超过 128 位')
    .optional()
});
export type UpdateAdminUserInput = z.infer<typeof UpdateAdminUserInputSchema>;
