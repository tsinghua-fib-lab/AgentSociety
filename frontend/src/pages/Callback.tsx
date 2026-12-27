import { Result, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AuthCallback } from "../components/Auth";
import { sdkConfig } from "../components/authState";

const Callback = () => {
    const { t } = useTranslation();
    return (
        <AuthCallback
            sdkConfig={sdkConfig}
            signinOrigin=""
            signinPath="/api/signin"
            error={() => <Result status="error" title={t('common.signInFailed')}
                extra={<Link to="/">{t('common.home')}</Link>} />}
            onRedirect={() => {
                const href = localStorage.getItem("backHref") || "/";
                localStorage.removeItem("backHref");
                const target = URL.canParse(href, location.origin) && new URL(href, location.origin);
                location.replace(target && target.origin === location.origin ? target.href : "/");
            }}
        >
            <Result icon={<Spin />} title={t('common.signingIn')} />
        </AuthCallback>
    );
}

export default Callback;
