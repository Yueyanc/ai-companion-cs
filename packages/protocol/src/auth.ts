import { z } from 'zod';

export const AuthStatusSchema = z.object({
  authRequired: z.boolean(),
  authenticated: z.boolean(),
  username: z.string().nullable().default(null)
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
