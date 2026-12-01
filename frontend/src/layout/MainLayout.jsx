import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { CloudOff, X } from 'lucide-react';
import { useDevice } from '../context/DeviceContext';
import Navbar from '../components/Navbar';
import MobileDock from '../components/MobileDock';
import MedAgentWidget from '../components/MedAgent/MedAgentWidget';

const MainLayout = ({ children }) => {
  const { isMobile } = useDevice();
  const location = useLocation();
  const isAIImport = location.pathname === '/ai-import';
  const [syncUnregistered, setSyncUnregistered] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  useEffect(() => {
    let mounted = true;
    async function checkSyncStatus() {
      if (!window.electronAPI?.deviceAuth?.getStatus) return;
      try {
        const status = await window.electronAPI.deviceAuth.getStatus();
        if (mounted && status && status.isEnrolled === false) {
          setSyncUnregistered(true);
        }
      } catch (_) {}
    }
    checkSyncStatus();
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <div className="w-screen h-screen overflow-hidden bg-[var(--bg-main)] relative">
      <div 
        className={`fixed top-0 left-0 right-0 z-40 transition-transform duration-500 ease-in-out ${
          isAIImport ? '-translate-y-full' : 'translate-y-0'
        }`}
      >
        <Navbar />
      </div>

      <main
        className="w-full h-full overflow-y-auto transition-all duration-500"
        style={{
          transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
          paddingTop: isAIImport ? '0px' : (isMobile ? '0px' : '60px'),
          paddingBottom: isAIImport ? '0px' : (isMobile ? '70px' : '0px'),
        }}
      >
        {!isAIImport && syncUnregistered && !bannerDismissed && (
          <div className="mx-4 mt-3 px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-3 text-amber-800 text-xs font-medium">
            <div className="flex items-center gap-2 min-w-0">
              <CloudOff size={15} className="flex-shrink-0 text-amber-600" />
              <span>
                Cloud synchronization requires device registration and is currently unavailable. Local offline pharmacy operations continue normally.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss cloud sync notice"
              className="text-amber-600 hover:text-amber-900 cursor-pointer flex-shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}
        {children}
      </main>

      <div 
        className={`fixed bottom-0 left-0 right-0 z-40 transition-transform duration-500 ease-in-out ${
          isAIImport ? 'translate-y-full' : 'translate-y-0'
        }`}
      >
        <MobileDock />
      </div>

      {!isAIImport && <MedAgentWidget />}
    </div>
  );
};

export default MainLayout;
