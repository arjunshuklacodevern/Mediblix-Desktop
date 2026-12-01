import React, { useState, useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { DeviceProvider } from './context/DeviceContext';
import { ThemeProvider } from './context/ThemeContext';
import AuthState, { useAuth } from './context/AuthStates';
import MainLayout from './layout/MainLayout';
import LandingPage from './pages/LandingPage';
import StockManager from './pages/StockManager';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory';
import Orders from './pages/Orders';
import Customers from './pages/Customers';
import Settings from './pages/Settings';
import Billing from './pages/Billing';
import ProductDetails from './pages/ProductDetails';
import OrderDetails from './pages/OrderDetails';
import CustomerDetails from './pages/CustomerDetails';
import LoginPage from './pages/Login';
import DeviceActivationPage from './pages/DeviceActivation';
import AIImport from './pages/AIImport';
import Suppliers from './pages/Suppliers';
import Audits from './pages/Audits';

const DeviceGate = ({ children }) => {
  const [checking, setChecking] = useState(true);
  const [isEnrolled, setIsEnrolled] = useState(true);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let isMounted = true;

    async function checkDevice() {
      if (window.electronAPI?.deviceAuth?.getStatus) {
        try {
          const status = await window.electronAPI.deviceAuth.getStatus();
          if (isMounted) {
            const enrolled = Boolean(status?.isEnrolled);
            setIsEnrolled(enrolled);
            if (!enrolled && location.pathname !== '/activate') {
              navigate('/activate', { replace: true });
            } else if (enrolled && location.pathname === '/activate') {
              navigate('/login', { replace: true });
            }
          }
        } catch (_) {
          if (isMounted) setIsEnrolled(true);
        }
      }
      if (isMounted) setChecking(false);
    }

    checkDevice();
    return () => { isMounted = false; };
  }, [location.pathname, navigate]);

  if (checking) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-[var(--bg-main)] text-[var(--text-secondary)] text-sm font-sans">
        Initializing workstation...
      </div>
    );
  }

  if (!isEnrolled && location.pathname !== '/activate') {
    return null;
  }

  return children;
};

const ProtectedRoute = ({ children }) => {
  const { user, loading } = useAuth();
  
  if (loading) return <div>Loading...</div>;
  if (!user) return <Navigate to="/login" />;
  
  return children;
};

function App() {
  return (
    <ThemeProvider>
      <DeviceProvider>
        <HashRouter>
          <AuthState>
            <DeviceGate>
              <Routes>
                <Route path="/activate" element={<DeviceActivationPage />} />
                <Route path="/login" element={<LoginPage />} />
                <Route
                  path="/*"
                  element={
                    <ProtectedRoute>
                      <MainLayout>
                        <Routes>
                          <Route path="/" element={<LandingPage />} />
                          <Route path="/stock" element={<StockManager />} />
                          <Route path="/dashboard" element={<Dashboard />} />
                          <Route path="/audits" element={<Audits />} />
                          <Route path="/calendar" element={<Navigate to="/audits?tab=activity-calendar" replace />} />
                          <Route path="/inventory" element={<Inventory />} />
                          <Route path="/orders" element={<Orders />} />
                          <Route path="/customers" element={<Customers />} />
                          <Route path="/settings" element={<Settings />} />
                          <Route path="/billing" element={<Billing />} />
                          <Route path="/product/:id" element={<ProductDetails />} />
                          <Route path="/order-detail/:id" element={<OrderDetails />} />
                          <Route path="/customer/:id" element={<CustomerDetails />} />
                          <Route path="/ai-import" element={<AIImport />} />
                          <Route path="/suppliers" element={<Suppliers />} />
                        </Routes>
                      </MainLayout>
                    </ProtectedRoute>
                  }
                />
              </Routes>
            </DeviceGate>
          </AuthState>
        </HashRouter>
      </DeviceProvider>
    </ThemeProvider>
  );
}

export default App;
