import { APPLICATION_TYPE_METADATA } from '../data/stepCatalog';
import { ApplicationType } from '../types/cicd';

export interface WorkloadMetaEntry {
  type: ApplicationType;
  label: string;
  shortLabel: string;
  description: string;
  studioTitle: string;
}

const ORDER: ApplicationType[] = [
  'WebApplication',
  'LLMApplication',
  'MLApplication',
  'Infrastructure',
];

export const APPLICATION_TYPE_META_LIST: WorkloadMetaEntry[] = ORDER.map((type) => ({
  type,
  ...APPLICATION_TYPE_METADATA[type],
}));
