import type { UserDto } from "@sitekeep/shared";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { LoginPage } from "../../features/auth/pages/Login";
import { webModules } from "../modules";
import { ProjectShell } from "../layout/ProjectShell";
import { Shell } from "../layout/Shell";
import { LegacyProjectRedirect } from "./LegacyProjectRedirect";
// The offline queue page is in the main bundle: it must open without the network (a lazy chunk may not be cached).
import { SyncPage } from "../../offline/SyncPage";
// Every page is its own chunk (pages.tsx): a direct URL loads the shell and that page only.
import {
  AboutPage,
  AcceptInvitationPage,
  AccountPage,
  AdminPage,
  AssetsPage,
  BridgesPage,
  AfterLoginPage,
  CoordinationPage,
  DeletedPage,
  DeliveryPlanPage,
  DocComparePage,
  DocsPage,
  IssuesPage,
  LicencesPage,
  LocationsPage,
  NotificationsPage,
  OAuthConsentPage,
  OpenCdeSelectPage,
  OpenCdeUploadPage,
  OpenPage,
  PdfViewerPage,
  PhotosPage,
  ProjectSettingsPage,
  ProjectStatusPage,
  ProjectTodayPage,
  ProjectsPage,
  ReportsPage,
  ReviewsPage,
  ShareLinkPage,
  SheetsPage,
  SpecAnalysisPage,
  TodayPage,
  ViewerPage,
  WorksHub,
  WorksPage,
} from "./pages";

/** A deep link opened signed out (e.g. /projects/{id}): remember it, sign in, then land on it instead of /home. */
function SignInFirst() {
  const location = useLocation();
  try {
    const path = location.pathname + location.search;
    if (path !== "/" && path.startsWith("/") && !path.startsWith("//")) sessionStorage.setItem("sitekeep.returnTo", path);
  } catch {
    /* storage blocked: the link is simply not remembered */
  }
  return <Navigate to="/login" replace />;
}

export function AppRoutes({ user }: { user: UserDto | null }) {
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/invite" element={<AcceptInvitationPage />} />
        <Route path="/share" element={<ShareLinkPage />} />
        <Route path="/about" element={<AboutPage signedIn={false} />} />
        <Route path="/about/licences" element={<LicencesPage signedIn={false} />} />
        <Route path="/oauth/consent" element={<OAuthConsentPage />} />
        <Route path="/opencde/upload" element={<OpenCdeUploadPage />} />
        <Route path="/opencde/select" element={<OpenCdeSelectPage />} />
        <Route path="*" element={<SignInFirst />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<AfterLoginPage />} />
      <Route path="/invite" element={<AcceptInvitationPage />} />
      <Route path="/share" element={<ShareLinkPage />} />
      <Route path="/oauth/consent" element={<OAuthConsentPage />} />
      <Route path="/opencde/upload" element={<OpenCdeUploadPage />} />
      <Route path="/opencde/select" element={<OpenCdeSelectPage />} />
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/home" replace />} />
        <Route path="home" element={<ProjectsPage />} />
        <Route path="administration" element={user.isAdmin || user.isAuditor ? <AdminPage /> : <Navigate to="/home" replace />} />
        <Route path="admin" element={<Navigate to="/administration" replace />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="about" element={<AboutPage signedIn />} />
        <Route path="about/licences" element={<LicencesPage signedIn />} />
        <Route path="tasks" element={<TodayPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="sync" element={<SyncPage />} />
        <Route path="today" element={<Navigate to="/tasks" replace />} />
        <Route path="projects/:pid" element={<ProjectShell />}>
          <Route index element={<Navigate to="sheets" replace />} />
          <Route path="today" element={<ProjectTodayPage />} />
          <Route path="files" element={<DocsPage />} />
          <Route path="files/:fid" element={<DocsPage />} />
          <Route path="deleted" element={<DeletedPage />} />
          {/* One URL for every document viewer (#206/#209): the old PDF address opens the same view. */}
          <Route path="view/:versionId" element={<LegacyViewRedirect />} />
          <Route path="compare" element={<DocComparePage />} />
          <Route path="sheets" element={<SheetsPage />} />
          <Route path="sheets/:sheetId" element={<SheetsPage />} />
          <Route path="delivery-plan" element={<DeliveryPlanPage />} />
          <Route path="open/:versionId" element={<OpenPage />} />
          <Route element={<WorksHub />}>
            <Route path="works" element={<WorksPage />} />
            <Route path="works/:wid" element={<WorksPage />} />
          </Route>
          <Route path="issues" element={<IssuesPage />} />
          <Route path="issues/:iid" element={<IssuesPage />} />
          <Route path="photos" element={<PhotosPage />} />
          <Route path="reviews" element={<ReviewsPage />} />
          <Route path="reviews/:rid" element={<ReviewsPage />} />
          <Route path="locations" element={<LocationsPage />} />
          <Route path="bridges" element={<BridgesPage />} />
          <Route path="assets" element={<AssetsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="viewer" element={<ViewerPage />} />
          <Route path="coordination" element={<Navigate to="sets" replace />} />
          <Route path="coordination/:section" element={<CoordinationPage />} />
          <Route path="coordination/:section/:id" element={<CoordinationPage />} />
          {webModules.flatMap((m) => (m.projectRoutes ?? []).map((r) => <Route key={`${m.id}:${r.path}`} path={r.path} element={r.element} />))}
          <Route path="settings" element={<ProjectSettingsPage />} />
          <Route path="sistem-durumu" element={<ProjectStatusPage />} />
          <Route path="spec" element={<SpecAnalysisPage />} />
          <Route path="spec/:rid" element={<SpecAnalysisPage />} />
        </Route>
        <Route path="p/:pid/*" element={<LegacyProjectRedirect />} />
        <Route path="*" element={<Navigate to="/home" replace />} />
      </Route>
    </Routes>
  );
}

/** The old PDF viewer address (/view/:versionId): the same view at /open/:versionId?as=pdf, query kept. */
function LegacyViewRedirect() {
  const { pid, versionId } = useParams();
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  q.set("as", "pdf");
  return <Navigate replace to={`/projects/${pid}/open/${versionId}?${q.toString()}`} />;
}
