import type { User } from '../types';

export function hasPerm(user: User, code: string) {
  return Boolean(user.permissions?.includes(code) || user.permissions?.includes('apisix:admin:*'));
}

export function canManageEnvs(user: User) {
  return hasPerm(user, 'apisix:admin:env');
}

export function canManageAuth(user: User) {
  return hasPerm(user, 'apisix:admin:auth');
}

export function canReadEnv(user: User, envId: string) {
  return Boolean(envId) && (hasPerm(user, 'apisix:env:' + envId + ':read') || canWriteEnv(user, envId));
}

export function canWriteEnv(user: User, envId: string) {
  return Boolean(envId) && (canManageEnvs(user) || hasPerm(user, 'apisix:env:' + envId + ':write'));
}
