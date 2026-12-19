import {
    BrowserRouter as Router,
    Routes,
    Route,
    Navigate,
    Outlet,
    useLocation,
} from "react-router-dom";
import { ThemeProvider } from "@/client/components/theme-provider";
import { Toaster } from "@/client/components/ui/sonner";
import { AdminLayout } from "@/client/components/admin/layout";
import { AuthPage } from "./pages/auth/AuthPage";
import { SignPage } from "./pages/sign/SignPage";
import { ContractsPage } from "./pages/contracts/ContractsPage";
import { FillPage } from "./pages/fill/FillPage";
import { SurveysPage } from "./pages/surveys/SurveysPage";
import { AccountPage } from "./pages/account/AccountPage";
import { DashboardPage } from "./pages/dashboard/DashboardPage";
import { WorkbenchPage } from "./pages/workbench/WorkbenchPage";
import { OrdersPage } from "./pages/orders/OrdersPage";
import { OrderDetailPage } from "./pages/orders/OrderDetailPage";
import { CasesPage } from "./pages/cases/CasesPage";
import { CaseDetailPage } from "./pages/cases/CaseDetailPage";
import { CustomerPage } from "./pages/customers/CustomerPage";
import { EmailsPage } from "./pages/emails/EmailsPage";
import { AutomationPage } from "./pages/automation/AutomationPage";
import { JobsPage } from "./pages/jobs/JobsPage";
import { SettingsPage } from "./pages/settings/SettingsPage";
import { StatisticsPage } from "./pages/settings/StatisticsPage";
import { AgentConfigPage } from "./pages/settings/AgentConfigPage";
import { getAuth } from "./methods/auth";

function PrivateRoute() {
    const location = useLocation();
    if (!getAuth()) {
        return <Navigate to="/auth" replace state={{ from: location }} />;
    }
    return <Outlet />;
}

export default function App() {
    return (
        <ThemeProvider defaultTheme="light">
            <Router>
                <Routes>
                    <Route path="/auth" element={<AuthPage />} />
                    <Route path="/sign" element={<SignPage />} />
                    <Route path="/fill" element={<FillPage />} />
                    <Route element={<PrivateRoute />}>
                        <Route path="/" element={<Navigate to="/dashboard" replace />} />
                        <Route path="/*" element={
                            <AdminLayout>
                                <Route path="/dashboard" element={<DashboardPage />} />
                                <Route path="/workbench" element={<WorkbenchPage />} />
                                <Route path="/workbench/:chatId" element={<WorkbenchPage />} />
                                <Route path="/cases" element={<CasesPage />} />
                                <Route path="/cases/:id" element={<CaseDetailPage />} />
                                <Route path="/orders" element={<OrdersPage />} />
                                <Route path="/orders/:id" element={<OrderDetailPage />} />
                                <Route path="/contracts" element={<ContractsPage />} />
                                <Route path="/surveys" element={<SurveysPage />} />
                                <Route path="/customers" element={<CustomerPage />} />
                                <Route path="/emails" element={<EmailsPage />} />
                                <Route path="/automation" element={<AutomationPage />} />
                                <Route path="/jobs" element={<JobsPage />} />
                                <Route path="/account" element={<AccountPage />} />
                                <Route path="/statistics" element={<StatisticsPage />} />
                                <Route path="/agent-config" element={<AgentConfigPage />} />
                                <Route path="/settings" element={<SettingsPage />} />
                                <Route path="*" element={<p className="text-muted-foreground">找不到这个页面。</p>} />
                            </AdminLayout>
                        } />
                    </Route>
                </Routes>
            </Router>
            <Toaster />
        </ThemeProvider>
    );
}
