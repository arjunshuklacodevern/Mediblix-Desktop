import React from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { DeviceProvider } from './context/DeviceContext';
import { ThemeProvider } from './context/ThemeContext';
import { BillingProvider } from './context/BillingStates';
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
import ManagerSetupPage from './pages/ManagerSetup';
import AIImport from './pages/AIImport';
import Suppliers from './pages/Suppliers';
import Audits from './pages/Audits';

const ProtectedRoute = ({ children }) => {
  const { user, loading, setupLoading, needsSetup } = useAuth();

  if (loading || setupLoading) return <div>Loading...</div>;
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!user) return <Navigate to="/login" replace />;

  return children;
};

const PublicLoginRoute = () => {
  const { user, loading, setupLoading, needsSetup } = useAuth();

  if (loading || setupLoading) return <div>Loading...</div>;
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to="/" replace />;

  return <LoginPage />;
};

const SetupRoute = () => {
  const { user, loading, setupLoading, needsSetup } = useAuth();

  if (loading || setupLoading) return <div>Loading...</div>;
  if (!needsSetup) return <Navigate to={user ? '/' : '/login'} replace />;

  return <ManagerSetupPage />;
};

function App() {
  return (
    <ThemeProvider>
      <DeviceProvider>
        <HashRouter>
          <AuthState>
            <BillingProvider>
              <Routes>
                <Route path="/setup" element={<SetupRoute />} />
                <Route path="/login" element={<PublicLoginRoute />} />
                <Route path="/activate" element={<Navigate to="/login" replace />} />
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
            </BillingProvider>
          </AuthState>
        </HashRouter>
      </DeviceProvider>
    </ThemeProvider>
  );
}

export default App;
