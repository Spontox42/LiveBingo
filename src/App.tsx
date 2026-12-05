import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { NativeAppBridge } from './components/NativeAppBridge.tsx';
import { PreferencesProvider } from './context/PreferencesContext.tsx';
import { DriveAuthPage } from './pages/DriveAuthPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { PrivacyPage } from './pages/PrivacyPage.tsx';
import { RoomPage } from './pages/RoomPage.tsx';
import { TvPage } from './pages/TvPage.tsx';

export default function App() {
  return (
    <PreferencesProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <NativeAppBridge />
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/drive-auth" element={<DriveAuthPage />} />
          <Route path="/confidentialite" element={<PrivacyPage />} />
          <Route path="/r/:code/tv" element={<TvPage />} />
          <Route path="/r/:code" element={<RoomPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </PreferencesProvider>
  );
}
