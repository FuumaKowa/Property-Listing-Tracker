import React, { createContext, useContext, useEffect, useState } from 'react';

export type AuthRole = 'super_admin' | 'admin' | 'agent' | 'user';

export interface SessionUser {
  id: number;
  username: string;
  displayName: string | null;
  role: AuthRole;
}

interface AuthContextValue {
  workflowEnabled: boolean;
  user: SessionUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<string | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [workflowEnabled,setWorkflowEnabled]=useState(false);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((response) => response.json())
      .then((data) => {setUser(data.authenticated ? data.user : null);setWorkflowEnabled(data.workflowEnabled===true);})
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const login = async (username: string, password: string) => {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    if (!response.ok) return data.error || 'Unable to sign in.';
    setUser(data.user);
    const current=await fetch('/api/auth/me').then(r=>r.json()).catch(()=>null);
    setWorkflowEnabled(current?.workflowEnabled===true);
    return null;
  };

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, loading, login, logout, workflowEnabled }}>{children}</AuthContext.Provider>;
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
