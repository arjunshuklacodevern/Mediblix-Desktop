import React, { useState } from "react";
import { KeyRound, ShieldAlert, LogOut, Check, Eye, EyeOff } from "lucide-react";
import axios from "axios";

const MandatoryPasswordChangeModal = ({ isOpen, onSuccess, onLogout, user }) => {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  if (!isOpen) return null;

  const hasLength = newPassword.length >= 8;
  const hasLetter = /[a-zA-Z]/.test(newPassword);
  const hasNumber = /\d/.test(newPassword);
  const isComplex = hasLength && hasLetter && hasNumber;
  const isMatched = newPassword === confirmPassword && confirmPassword.length > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    if (!currentPassword) {
      setError("Please enter your current temporary password.");
      return;
    }

    if (!isComplex) {
      setError("New password must be at least 8 characters long and contain both letters and numbers.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("New passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      const backendUrl = import.meta.env.VITE_BACKEND_URL || "";
      const userInfoStr = localStorage.getItem("userInfo");
      const userInfo = userInfoStr ? JSON.parse(userInfoStr) : {};

      const { data } = await axios.post(
        `${backendUrl}/api/users/change-initial-password`,
        { currentPassword, newPassword },
        {
          headers: {
            Authorization: `Bearer ${userInfo.token}`,
            "Content-Type": "application/json",
          },
        }
      );

      const updatedUser = {
        ...userInfo,
        ...data,
        mustChangePassword: false,
      };
      localStorage.setItem("userInfo", JSON.stringify(updatedUser));
      onSuccess(updatedUser);
    } catch (err) {
      const msg = err.response?.data?.message || err.message || "Failed to update password.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-white/95 backdrop-blur-2xl rounded-[28px] w-full max-w-[440px] overflow-hidden border border-white/80 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.25)] animate-in zoom-in-95 duration-200">
        <div className="p-7">
          <div className="w-16 h-16 rounded-[22px] bg-gradient-to-b from-amber-50 to-amber-100/70 border border-amber-200/50 shadow-[0_8px_16px_-4px_rgba(245,158,11,0.2)] flex items-center justify-center mx-auto mb-4 text-amber-600">
            <KeyRound size={30} strokeWidth={2.2} />
          </div>

          <div className="text-center">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-700 rounded-full text-[11px] font-semibold tracking-wide border border-amber-200/80 mb-2">
              <ShieldAlert size={13} className="text-amber-500" />
              <span>First-Run Security Requirement</span>
            </div>

            <h2 className="text-[20px] font-bold text-gray-900 tracking-tight">
              Create Your Password
            </h2>

            <p className="text-[13px] text-gray-500 mt-1 leading-relaxed px-2">
              Welcome, <strong className="text-gray-800">{user?.name || "Pharmacy Manager"}</strong>. Please replace your temporary initial password before accessing pharmacy operations.
            </p>
          </div>

          {error && (
            <div className="mt-4 p-3 bg-red-50 border border-red-200/80 rounded-xl text-red-600 text-[12px] text-center">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
            <div>
              <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
                Current Temporary Password
              </label>
              <div className="relative">
                <input
                  type={showCurrent ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter initial password"
                  required
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-[13px] text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent(!showCurrent)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showCurrent ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
                New Secure Password
              </label>
              <div className="relative">
                <input
                  type={showNew ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 8 chars, letters & numbers"
                  required
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-[13px] text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowNew(!showNew)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showNew ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>

              <div className="mt-2 flex items-center gap-3 text-[11px] text-gray-500">
                <span className={`inline-flex items-center gap-1 ${hasLength ? "text-emerald-600 font-semibold" : "text-gray-400"}`}>
                  <Check size={12} className={hasLength ? "opacity-100" : "opacity-30"} /> 8+ chars
                </span>
                <span className={`inline-flex items-center gap-1 ${hasLetter ? "text-emerald-600 font-semibold" : "text-gray-400"}`}>
                  <Check size={12} className={hasLetter ? "opacity-100" : "opacity-30"} /> Letters
                </span>
                <span className={`inline-flex items-center gap-1 ${hasNumber ? "text-emerald-600 font-semibold" : "text-gray-400"}`}>
                  <Check size={12} className={hasNumber ? "opacity-100" : "opacity-30"} /> Numbers
                </span>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                required
                className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-[13px] text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
              />
              {confirmPassword.length > 0 && !isMatched && (
                <p className="text-[11px] text-red-500 mt-1">Passwords do not match</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading || !isComplex || !isMatched}
              className="w-full mt-4 py-2.5 px-4 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold rounded-xl shadow-md shadow-blue-500/20 hover:shadow-lg hover:shadow-blue-500/30 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? "Updating Password..." : "Set New Password & Continue"}
            </button>
          </form>

          <div className="mt-4 pt-3 border-t border-gray-100 text-center">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-gray-400 hover:text-gray-600 transition-colors"
            >
              <LogOut size={13} /> Log out and exit
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MandatoryPasswordChangeModal;
