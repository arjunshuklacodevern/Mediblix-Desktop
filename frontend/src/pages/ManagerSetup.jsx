import React, { useState } from "react";
import { useAuth } from "../context/AuthStates";
import { User, Mail, Lock, Eye, EyeOff, Loader2, ShieldCheck, Check } from "lucide-react";
import { useNavigate } from "react-router-dom";
import ThemeToggle from "../components/ThemeToggle";

const ManagerSetupPage = () => {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const { setupManager } = useAuth();
  const navigate = useNavigate();

  const hasLength = password.length >= 8;
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumber = /\d/.test(password);
  const isComplex = hasLength && hasLetter && hasNumber;
  const isMatched = password === confirmPassword && confirmPassword.length > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    if (name.trim().length < 2) {
      setError("Please enter your full name (at least 2 characters).");
      return;
    }

    if (!isComplex) {
      setError("Password must be at least 8 characters long and contain both letters and numbers.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      await setupManager({
        name: name.trim(),
        email: email.trim(),
        password,
        confirmPassword,
      });
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Failed to complete Manager setup.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-2 bg-[var(--bg-main)] overflow-y-auto font-sans">
      <div className="flex flex-col justify-center items-center p-6 lg:p-12 relative bg-[var(--bg-card)]">
        <div className="absolute top-6 right-6">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-[400px]">
          <div className="mb-6 text-left">
            <img src="./Mediblix-logo.png" alt="Mediblix Logo" className="w-16 h-16 object-contain mb-4" />
            <div className="inline-flex items-center gap-2 px-3 py-1 bg-green-500/10 text-green-600 dark:text-green-400 rounded-full text-[10px] font-bold mb-4 tracking-wider uppercase border border-green-500/20">
              <ShieldCheck size={12} />
              First-Time Setup
            </div>
            <h1 className="text-3xl font-black text-[var(--text-primary)] mb-2 tracking-tight">
              Manager Setup
            </h1>
            <p className="text-[var(--text-secondary)] text-sm leading-relaxed">
              Create your Pharmacy Manager account to secure this workstation. You will use these credentials to sign in going forward.
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 rounded-lg text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-widest ml-1">
                Manager Name
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-[var(--text-secondary)] group-focus-within:text-green-600 transition-colors">
                  <User size={16} />
                </div>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Pharmacy Manager"
                  className="w-full pl-10 pr-4 py-3 bg-[var(--bg-main)] border border-[var(--border-soft)] rounded-2xl text-[var(--text-primary)] text-sm focus:outline-none focus:ring-4 focus:ring-green-500/10 focus:border-green-600 transition-all placeholder:text-[var(--text-secondary)]/50 shadow-sm"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-widest ml-1">
                Email
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-[var(--text-secondary)] group-focus-within:text-green-600 transition-colors">
                  <Mail size={16} />
                </div>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="manager@pharmacy.com"
                  className="w-full pl-10 pr-4 py-3 bg-[var(--bg-main)] border border-[var(--border-soft)] rounded-2xl text-[var(--text-primary)] text-sm focus:outline-none focus:ring-4 focus:ring-green-500/10 focus:border-green-600 transition-all placeholder:text-[var(--text-secondary)]/50 shadow-sm"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-widest ml-1">
                Password
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-[var(--text-secondary)] group-focus-within:text-green-600 transition-colors">
                  <Lock size={16} />
                </div>
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 8 chars, letters & numbers"
                  className="w-full pl-10 pr-10 py-3 bg-[var(--bg-main)] border border-[var(--border-soft)] rounded-2xl text-[var(--text-primary)] text-sm focus:outline-none focus:ring-4 focus:ring-green-500/10 focus:border-green-600 transition-all placeholder:text-[var(--text-secondary)]/50 shadow-sm"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-widest ml-1">
                Confirm Password
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-[var(--text-secondary)] group-focus-within:text-green-600 transition-colors">
                  <Lock size={16} />
                </div>
                <input
                  type={showConfirm ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full pl-10 pr-10 py-3 bg-[var(--bg-main)] border border-[var(--border-soft)] rounded-2xl text-[var(--text-primary)] text-sm focus:outline-none focus:ring-4 focus:ring-green-500/10 focus:border-green-600 transition-all placeholder:text-[var(--text-secondary)]/50 shadow-sm"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(!showConfirm)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-[var(--text-secondary)]">
              <div className={`flex items-center gap-1.5 ${hasLength ? "text-green-600 font-semibold" : ""}`}>
                <Check size={13} /> 8+ characters
              </div>
              <div className={`flex items-center gap-1.5 ${hasLetter && hasNumber ? "text-green-600 font-semibold" : ""}`}>
                <Check size={13} /> Letters & numbers
              </div>
              <div className={`flex items-center gap-1.5 col-span-2 ${isMatched ? "text-green-600 font-semibold" : ""}`}>
                <Check size={13} /> Passwords match
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3.5 rounded-2xl shadow-lg shadow-green-500/20 transition-all active:scale-[0.98] disabled:opacity-70 flex items-center justify-center gap-2 cursor-pointer mt-2"
            >
              {isSubmitting ? <Loader2 className="animate-spin" size={18} /> : "Complete Setup"}
            </button>
          </form>

          <div className="mt-8 text-center">
            <p className="text-[11px] font-medium text-gray-400 tracking-wide uppercase">
              Powered by <span className="text-green-600 font-black">Mediblix</span>
            </p>
          </div>
        </div>
      </div>

      <div className="hidden lg:block relative bg-[#16a34a] overflow-hidden">
        <div className="relative h-full flex flex-col items-center justify-center p-12">
          <div className="bg-white/10 backdrop-blur-3xl rounded-[3rem] p-10 w-full max-w-[500px] border border-white/20 shadow-2xl flex flex-col items-center">
            <h2 className="text-3xl font-black text-white leading-tight mb-6 text-center">
              Welcome to Mediblix <br />
              <span className="text-green-200">Local-First Pharmacy.</span>
            </h2>
            <p className="text-white/90 text-sm text-center leading-relaxed max-w-sm mb-8">
              Set up your Pharmacy Manager credentials once. All data stays securely stored on this device and works seamlessly offline.
            </p>
            <img
              src="./login_illustration.png"
              alt="Mediblix Setup"
              className="w-full max-w-[360px] rounded-[1.5rem] object-cover shadow-2xl border border-white/10"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default ManagerSetupPage;
