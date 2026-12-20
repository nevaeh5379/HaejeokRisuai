import type { CbsEntry } from "../../base";
import { CalcCbsFunction } from "./calc";
import { RoundCbsFunction } from "./round";
import { FloorCbsFunction } from "./floor";
import { CeilCbsFunction } from "./ceil";
import { AbsCbsFunction } from "./abs";
import { RemaindCbsFunction } from "./remaind";
import { ToNumberCbsFunction } from "./toNumber";
import { PowCbsFunction } from "./pow";
import { MinCbsFunction } from "./min";
import { MaxCbsFunction } from "./max";
import { SumCbsFunction } from "./sum";
import { AverageCbsFunction } from "./average";
import { FixNumCbsFunction } from "./fixNum";
import { RandIntCbsFunction } from "./randInt";
import { DiceCbsFunction } from "./dice";
import { RandomCbsFunction } from "./random";
import { PickCbsFunction } from "./pick";
import { RollCbsFunction } from "./roll";
import { RollPCbsFunction } from "./rollP";

/**
 * Creates all math and random CBS entries.
 * 수학·난수 CBS 항목을 모두 생성합니다.
 *
 * @returns List of math and random CBS entries. 수학·난수 CBS 항목 목록입니다.
 */
export function createMathCbsEntries(): CbsEntry[] {
  return [
    new CalcCbsFunction(),
    new RoundCbsFunction(),
    new FloorCbsFunction(),
    new CeilCbsFunction(),
    new AbsCbsFunction(),
    new RemaindCbsFunction(),
    new ToNumberCbsFunction(),
    new PowCbsFunction(),
    new MinCbsFunction(),
    new MaxCbsFunction(),
    new SumCbsFunction(),
    new AverageCbsFunction(),
    new FixNumCbsFunction(),
    new RandIntCbsFunction(),
    new DiceCbsFunction(),
    new RandomCbsFunction(),
    new PickCbsFunction(),
    new RollCbsFunction(),
    new RollPCbsFunction(),
  ];
}
