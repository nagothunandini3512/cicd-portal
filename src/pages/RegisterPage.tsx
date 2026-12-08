import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

import { SifyLogo } from '../components/SifyLogo';

export const RegisterPage: React.FC = () => {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await register({
        full_name: fullName.trim(),
        organization: organization.trim(),
        email: email.trim(),
        username: username.trim(),
        password,
        confirm_password: confirmPassword,
      });
      navigate(res.redirect_to || '/subscribe', { replace: true });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-gradient-to-br from-[#062130] via-[#0B3347] to-[#0E435C] flex flex-col justify-center items-center px-4 py-12">
      <div className="relative z-10 w-full max-w-lg">
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-white/20 bg-white p-8 space-y-4 shadow-2xl"
        >
          <div className="space-y-2">
            <Link to="/" className="inline-block">
              <SifyLogo variant="light-bg" />
            </Link>
            <h1 className="text-[22px] font-bold text-[#0C3346] tracking-tight">
              Create your customer account
            </h1>
            <p className="text-xs text-[#64748B]">
              Register first, then activate your subscription to provision your dedicated CI/CD toolchain.
            </p>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Full Name</label>
              <input
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Jordan Taylor"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Organization / Company</label>
              <input
                type="text"
                required
                minLength={2}
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="Sify Enterprise Cloud"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Work Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="jordan@company.io"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Username</label>
              <input
                type="text"
                required
                minLength={3}
                pattern="^[a-zA-Z0-9_.-]+$"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="jtaylor"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs font-mono text-[#0F2433]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Confirm Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-3 py-2 rounded-md bg-white border border-[#CBD5E1] focus:border-[#0C3346] focus:ring-2 focus:ring-[#0C3346]/15 focus:outline-none text-xs text-[#0F2433]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-[#0C3346] hover:bg-[#134760] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{submitting ? 'Creating Account...' : 'Create Account & Continue'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          <div className="pt-2 border-t border-[#E2E8F0] text-center text-xs text-[#64748B]">
            Already registered?{' '}
            <Link to="/login" className="text-[#0C3346] hover:underline font-semibold">
              Sign in here
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
};
