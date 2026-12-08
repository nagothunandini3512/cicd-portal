import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

import { SifyLogo } from '../components/SifyLogo';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await login(username.trim(), password);
      if (res.redirect_to === '/workspace') {
        navigate('/pipelines', { replace: true });
      } else {
        navigate(res.redirect_to || '/subscribe', { replace: true });
      }
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Unable to sign in. Verify your credentials and backend connectivity.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-gradient-to-br from-[#062130] via-[#0B3347] to-[#0E435C] flex flex-col justify-center items-center px-4 py-12">
      {/* Subtle geometric constellation backdrop matching Sify CloudInfinit login */}
      <svg
        className="pointer-events-none select-none absolute inset-0 w-full h-full opacity-25"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <g stroke="#5CB2CE" strokeWidth="1" fill="none">
          <line x1="60" y1="680" x2="210" y2="620" />
          <line x1="210" y1="620" x2="340" y2="750" />
          <line x1="210" y1="620" x2="120" y2="490" />
          <line x1="340" y1="750" x2="520" y2="680" />
          <line x1="980" y1="720" x2="1150" y2="610" />
          <line x1="1150" y1="610" x2="1320" y2="690" />
          <line x1="1150" y1="610" x2="1240" y2="450" />
          <line x1="1240" y1="450" x2="1390" y2="520" />
        </g>
        <g fill="#8BD6EE">
          <circle cx="210" cy="620" r="4" />
          <circle cx="340" cy="750" r="3" />
          <circle cx="120" cy="490" r="3" />
          <circle cx="1150" cy="610" r="4" />
          <circle cx="1240" cy="450" r="3" />
          <circle cx="1320" cy="690" r="3" />
        </g>
      </svg>

      <div className="relative z-10 w-full max-w-[430px]">
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-white/20 bg-white p-8 space-y-5 shadow-2xl"
        >
          <div className="space-y-2.5">
            <Link to="/" className="inline-block">
              <SifyLogo variant="light-bg" />
            </Link>
            <h1 className="text-[22px] font-bold text-[#0C3346] tracking-tight">
              Login to Your Account
            </h1>
            <p className="text-xs text-[#64748B]">
              Access your dedicated CI/CD pipelines, GitOps deployments, and workspaces.
            </p>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#334155] mb-1.5">
              Username or Email
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter Username"
              className="w-full px-3.5 py-2.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433] placeholder:text-[#94A3B8]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#334155] mb-1.5">
              Password
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter Password"
              className="w-full px-3.5 py-2.5 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433] placeholder:text-[#94A3B8]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>{submitting ? 'Authenticating...' : 'Login'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-[#E2E8F0]" />
            <span className="flex-shrink mx-3 text-[11px] text-[#64748B]">Or</span>
            <div className="flex-grow border-t border-[#E2E8F0]" />
          </div>

          <Link
            to="/register"
            className="w-full inline-flex items-center justify-center py-2.5 px-4 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F4F7FA] text-xs font-semibold text-[#0C3346] transition-colors"
          >
            Create Customer Account
          </Link>
        </form>
      </div>
    </div>
  );
};
