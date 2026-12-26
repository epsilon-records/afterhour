import type { HowItWorksPage } from '$lib/howItWorks';
import type { Locale } from '$lib/i18n';
import { de } from './de';
import { en } from './en';
import { nl } from './nl';

export const HOW_IT_WORKS: Record<Locale, HowItWorksPage> = { en, nl, de };
