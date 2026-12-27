import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import { resources } from './resources';

i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        supportedLngs: ['en', 'zh'],
        load: 'languageOnly',
        fallbackLng: 'zh',
        interpolation: {
            escapeValue: false,
        },
        resources
    });

export default i18n; 