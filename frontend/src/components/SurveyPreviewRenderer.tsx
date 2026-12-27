import { useMemo } from 'react';
import { Model } from 'survey-core';
import { Survey } from 'survey-react-ui';
import 'survey-core/survey-core.min.css';

export default function SurveyPreviewRenderer({ value }: { value: Record<string, unknown> }) {
    const model = useMemo(() => {
        const model = new Model(value);
        model.showCompleteButton = false;
        return model;
    }, [value]);
    return <Survey model={model} />;
}
