import React, { useState, useEffect, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import LoginPage from './components/Auth/LoginPage';
import FaqPage from './components/Public/FaqPage';
import ContactPage from './components/Public/ContactPage';
import ThankYouPage from './components/Public/ThankYouPage';
import PrivacyPolicyPage from './components/Public/PrivacyPolicyPage';
import TermsPage from './components/Public/TermsPage';
import NotFoundPage from './components/Public/NotFoundPage';
import CookieConsentBanner from './components/Common/CookieConsentBanner';
import SeoHead from './components/Common/SeoHead';
import api from './api/config';
import './App.css';

// Lazy-load role dashboards so admin/staff modules are isolated and code-split
const OwnerDashboard = lazy(() => import('./components/Owner/OwnerDashboard'));
const WardenDashboard = lazy(() => import('./components/Warden/WardenDashboard'));
const StudentDashboard = lazy(() => import('./components/Student/StudentDashboard'));

function ProtectedRoleRoute({ user, allowedRoles, children }) {
  if (!user) {
    return <Navigate to="/" replace />;
  }
  if (!allowedRoles.includes(user.role)) {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

/**
 * MAIN APP COMPONENT
 * Verifies active JWT session via GET /api/auth/me, avoids exposing `/admin`,
 * syncs GA4 analytics, and renders a proper 404 page for unknown paths.
 */
function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    setUser(null);
  };

  useEffect(() => {
    let active = true;

    const verifySession = async () => {
      const token = localStorage.getItem('token');
      if (!token) {
        localStorage.removeItem('user');
        if (active) setLoading(false);
        return;
      }

      try {
        const res = await api.get('/auth/me');
        const verifiedUser = res.data?.user;
        if (verifiedUser && verifiedUser.role) {
          const normalized = { ...verifiedUser, role: verifiedUser.role.toLowerCase() };
          localStorage.setItem('user', JSON.stringify(normalized));
          if (active) setUser(normalized);
        } else {
          handleLogout();
        }
      } catch (_) {
        handleLogout();
      } finally {
        if (active) setLoading(false);
      }
    };

    verifySession();

    const onUnauthorized = () => handleLogout();
    window.addEventListener('staytrack:unauthorized', onUnauthorized);
    return () => {
      active = false;
      window.removeEventListener('staytrack:unauthorized', onUnauthorized);
    };
  }, []);

  const handleLogin = (userData) => {
    setUser(userData);
  };

  if (loading) {
    return <div className="loading-screen">Verifying secure session...</div>;
  }

  const token = localStorage.getItem('token');

  return (
    <Router>
      <Suspense fallback={<div className="loading-screen">Loading module...</div>}>
        <Routes>
          <Route
            path="/"
            element={user ? <Navigate to="/dashboard" replace /> : <LoginPage onLogin={handleLogin} />}
          />

          {/* Public SEO & Informational Pages */}
          <Route path="/faq" element={<FaqPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/thank-you" element={<ThankYouPage />} />
          <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsPage />} />

          {/* Custom Non-/admin Operations Portals (never expose /admin) */}
          <Route
            path="/ops-owner-portal/*"
            element={
              <ProtectedRoleRoute user={user} allowedRoles={['owner']}>
                <>
                  <SeoHead title="Owner Operations Console | StayTrack" description="Private owner console for Sanmati Bhavan Hostel." path="/ops-owner-portal" noindex={true} />
                  <OwnerDashboard user={user} token={token} onLogout={handleLogout} />
                </>
              </ProtectedRoleRoute>
            }
          />

          <Route
            path="/ops-warden-portal/*"
            element={
              <ProtectedRoleRoute user={user} allowedRoles={['warden']}>
                <>
                  <SeoHead title="Warden Operations Console | StayTrack" description="Private warden operations desk for Sanmati Bhavan Hostel." path="/ops-warden-portal" noindex={true} />
                  <WardenDashboard user={user} token={token} onLogout={handleLogout} />
                </>
              </ProtectedRoleRoute>
            }
          />

          <Route
            path="/student/*"
            element={
              <ProtectedRoleRoute user={user} allowedRoles={['student']}>
                <>
                  <SeoHead title="Student Resident Dashboard | StayTrack" description="Private resident dashboard for Sanmati Bhavan Hostel." path="/student" noindex={true} />
                  <StudentDashboard user={user} token={token} onLogout={handleLogout} />
                </>
              </ProtectedRoleRoute>
            }
          />

          <Route
            path="/dashboard"
            element={
              user ? (
                user.role === 'owner' ? (
                  <Navigate to="/ops-owner-portal" replace />
                ) : user.role === 'warden' ? (
                  <Navigate to="/ops-warden-portal" replace />
                ) : (
                  <Navigate to="/student" replace />
                )
              ) : (
                <Navigate to="/" replace />
              )
            }
          />

          {/* Custom 404 Page (also captures /admin probes) */}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
      <CookieConsentBanner />
    </Router>
  );
}

export default App;
