import React, { useContext, useEffect } from "react";

import { useTranslation } from "react-i18next";
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Link } from 'react-router';
import ExperimentStatus from '../../components/ExperimentStatus';
import InfoPanel from "./LeftPanel";
import { RightPanel } from "./ChatBox";
import Deck from "./Deck";
import { useParams } from "react-router";
import { store, StoreContext } from "./store";
import { observer } from 'mobx-react-lite'
import TimelinePlayer from "./TimelinePlayer";

const Replay: React.FC = observer(() => {
    const { t } = useTranslation();
    const params = useParams();
    const expID = params.id;

    const store = useContext(StoreContext)

    useEffect(() => {
        store.init(expID)
    }, [expID, store]);

    return (
        <>
            <div className="replay-heading">
                <Link to="/console" aria-label={t('menu.experiments')}><ArrowLeftOutlined /></Link>
                <h1>{store.experiment?.name || t('replay.timelinePlayer.replay')}</h1>
                {store.experiment && <ExperimentStatus status={store.experiment.status} />}
            </div>
            <div className="deck">
                <Deck style={{}} />
            </div>
            <div className="control-progress">
                <TimelinePlayer initialInterval={1000} />
            </div>
            <div className="agentsociety-left">
                <InfoPanel />
            </div>
            <div className="agentsociety-right">
                <RightPanel />
            </div>
        </>
    );
});

const Page = () => {
    return (
        <StoreContext.Provider value={store}>
            <Replay />
        </StoreContext.Provider>
    );
}

export default Page;
