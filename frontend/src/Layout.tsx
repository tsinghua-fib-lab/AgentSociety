import { Layout } from "antd";
import { Link } from "react-router";
import RootMenu from "./Menu";

export default function RootLayout({
    children,
    selectedKey,
    homePage,
}: {
    children: React.ReactNode
    selectedKey: string
    homePage?: boolean
}) {
    return (
        <Layout className={homePage ? 'app home' : 'app'}>
            <Layout.Header className="app-header">
                <Link to="/" className="brand">
                    <img src="/logo.png" alt="AgentSociety" />
                </Link>
                <RootMenu selectedKey={selectedKey} />
            </Layout.Header>
            <Layout.Content>{children}</Layout.Content>
        </Layout>
    )
}
