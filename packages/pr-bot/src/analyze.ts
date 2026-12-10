import { renderComment } from './comment';
import { type BotConfig, type Profile, parseConfig } from './config';
import { type Detection, detect } from './detect';
import { type DiffFile, parseUnifiedDiff } from './diff';
import { decideGate, type GateDecision } from './gate';
import { type Prediction, predict } from './predict';

export interface AnalyzeInput {
  diff: string;
  profile: Profile;
  config?: BotConfig | string | null;
  labels?: string[];
  commitMessages?: string[];
  dashboardUrl?: string;
}

export interface AnalyzeResult {
  config: BotConfig;
  files: DiffFile[];
  detections: Detection[];
  prediction: Prediction;
  gate: GateDecision;
  comment: string;
}

/** diff 문자열 하나로 끝나는 순수 분석(봇·CLI·웹 API가 모두 이 함수를 쓴다) */
export function analyzeDiff(input: AnalyzeInput): AnalyzeResult {
  const config =
    typeof input.config === 'object' && input.config !== null
      ? input.config
      : parseConfig(input.config ?? null);
  const files = parseUnifiedDiff(input.diff);
  const detections = detect(files, config, input.profile.model);
  const prediction = predict(input.profile, detections, config);
  const gate = decideGate(prediction, config, { labels: input.labels, commitMessages: input.commitMessages });
  const comment = renderComment(prediction, detections, gate, {
    service: input.profile.service,
    profileSource: input.profile.source,
    dashboardUrl: input.dashboardUrl,
  });
  return { config, files, detections, prediction, gate, comment };
}
