import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setAccessToken } from '../services/apiClient';
import { computeTenantNexusBaseUrl, setTenantNexusBaseUrl } from '../utils/nexusUrl';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  full_name: string;
  organization: string;
  role: 'customer' | 'admin' | string;
  created_at: string;
}

export interface AuthSubscription {
  id: string;
  plan: string;
  status: 'PENDING' | 'PROVISIONING' | 'ACTIVE' | 'FAILED' | 'SUSPENDED' | string;
  namespace: string;
  created_at: string;
  activated_at?: string | null;
  latest_task_id?: string | null;
  latest_task_status?: string | null;
  latest_task_error?: string | null;
}

export interface ToolAvailabilityItem {
  tool_type: string;
  instance_name: string;
  status: string;
  version?: string | null;
  service_url?: string | null;
  internal_service_url?: string | null;
  last_health_check?: string | null;
  created_at: string;
}

interface AuthResponsePayload {
  access_token: string;
  token_type: string;
  expires_at: string;
  user: AuthUser;
  subscription: AuthSubscription | null;
  redirect_to: string;
}

interface MeResponsePayload {
  user: AuthUser;
  subscription: AuthSubscription | null;
  redirect_to: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  subscription: AuthSubscription | null;
  tools: ToolAvailabilityItem[];
  provisionedNexusUrl: string;
  redirectTo: string;
  loading: boolean;
  isAuthenticated: boolean;
  hasActiveSubscription: boolean;
  login: (username: string, password: string) => Promise<AuthResponsePayload>;
  register: (payload: {
    full_name: string;
    organization: string;
    email: string;
    username: string;
    password: string;
    confirm_password: string;
  }) => Promise<AuthResponsePayload>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<MeResponsePayload | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [subscription, setSubscription] = useState<AuthSubscription | null>(null);
  const [tools, setTools] = useState<ToolAvailabilityItem[]>([]);
  const [redirectTo, setRedirectTo] = useState<string>('/');
  const [loading, setLoading] = useState<boolean>(true);

  const provisionedNexusUrl = computeTenantNexusBaseUrl(subscription?.namespace, tools);
  setTenantNexusBaseUrl(provisionedNexusUrl);

  const loadSubscriptionTools = useCallback(async (sub: AuthSubscription | null) => {
    if (!sub || sub.status !== 'ACTIVE') {
      setTools([]);
      return;
    }
    try {
      const list = await apiRequest<ToolAvailabilityItem[]>('/api/subscriptions/current/tools');
      setTools(Array.isArray(list) ? list : []);
    } catch {
      setTools([]);
    }
  }, []);

  const refreshSession = useCallback(async (): Promise<MeResponsePayload | null> => {
    try {
      const me = await apiRequest<MeResponsePayload>('/api/auth/me');
      setUser(me.user);
      setSubscription(me.subscription);
      setRedirectTo(me.redirect_to);
      void loadSubscriptionTools(me.subscription);
      return me;
    } catch {
      setUser(null);
      setSubscription(null);
      setTools([]);
      setRedirectTo('/');
      return null;
    } finally {
      setLoading(false);
    }
  }, [loadSubscriptionTools]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const login = useCallback(
    async (username: string, password: string) => {
      const res = await apiRequest<AuthResponsePayload>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setAccessToken(res.access_token);
      setUser(res.user);
      setSubscription(res.subscription);
      setRedirectTo(res.redirect_to);
      void loadSubscriptionTools(res.subscription);
      return res;
    },
    [loadSubscriptionTools]
  );

  const register = useCallback(
    async (payload: {
      full_name: string;
      organization: string;
      email: string;
      username: string;
      password: string;
      confirm_password: string;
    }) => {
      const res = await apiRequest<AuthResponsePayload>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAccessToken(res.access_token);
      setUser(res.user);
      setSubscription(res.subscription);
      setTools([]);
      setRedirectTo(res.redirect_to);
      return res;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore if already expired
    } finally {
      setAccessToken(null);
      setUser(null);
      setSubscription(null);
      setTools([]);
      setTenantNexusBaseUrl('');
      setRedirectTo('/');
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        subscription,
        tools,
        provisionedNexusUrl,
        redirectTo,
        loading,
        isAuthenticated: Boolean(user),
        hasActiveSubscription: Boolean(subscription && subscription.status === 'ACTIVE'),
        login,
        register,
        logout,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

