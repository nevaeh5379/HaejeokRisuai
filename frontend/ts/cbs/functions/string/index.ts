import type { CbsEntry } from "../../base";
import { BlankCbsFunction } from "./blank";
import { BrCbsFunction } from "./br";
import { StartsWithCbsFunction } from "./startsWith";
import { EndsWithCbsFunction } from "./endsWith";
import { ContainsCbsFunction } from "./contains";
import { ReplaceCbsFunction } from "./replace";
import { SplitCbsFunction } from "./split";
import { JoinCbsFunction } from "./join";
import { SpreadCbsFunction } from "./spread";
import { TrimCbsFunction } from "./trim";
import { LengthCbsFunction } from "./length";
import { LowerCbsFunction } from "./lower";
import { UpperCbsFunction } from "./upper";
import { CapitalizeCbsFunction } from "./capitalize";
import { CbrCbsFunction } from "./cbr";
import { DecBoCbsFunction } from "./decBo";
import { DecBcCbsFunction } from "./decBc";
import { BoCbsFunction } from "./bo";
import { BcCbsFunction } from "./bc";
import { DisplayEscapedBracketOpenCbsFunction } from "./displayEscapedBracketOpen";
import { DisplayEscapedBracketCloseCbsFunction } from "./displayEscapedBracketClose";
import { DisplayEscapedAngleBracketOpenCbsFunction } from "./displayEscapedAngleBracketOpen";
import { DisplayEscapedAngleBracketCloseCbsFunction } from "./displayEscapedAngleBracketClose";
import { DisplayEscapedColonCbsFunction } from "./displayEscapedColon";
import { DisplayEscapedSemicolonCbsFunction } from "./displayEscapedSemicolon";
import { UnicodeEncodeCbsFunction } from "./unicodeEncode";
import { UnicodeDecodeCbsFunction } from "./unicodeDecode";
import { UCbsFunction } from "./u";
import { UeCbsFunction } from "./ue";
import { HashCbsFunction } from "./hash";
import { FromHexCbsFunction } from "./fromHex";
import { ToHexCbsFunction } from "./toHex";
import { XorCbsFunction } from "./xor";
import { XorDecryptCbsFunction } from "./xorDecrypt";
import { CryptCbsFunction } from "./crypt";
import { ReverseCbsFunction } from "./reverse";
import { TexCbsFunction } from "./tex";
import { RubyCbsFunction } from "./ruby";
import { CodeblockCbsFunction } from "./codeblock";

/**
 * Creates all string and encoding CBS entries.
 * 문자열·인코딩 CBS 항목을 모두 생성합니다.
 *
 * @returns List of string and encoding CBS entries. 문자열·인코딩 CBS 항목 목록입니다.
 */
export function createStringCbsEntries(): CbsEntry[] {
  return [
    new BlankCbsFunction(),
    new BrCbsFunction(),
    new StartsWithCbsFunction(),
    new EndsWithCbsFunction(),
    new ContainsCbsFunction(),
    new ReplaceCbsFunction(),
    new SplitCbsFunction(),
    new JoinCbsFunction(),
    new SpreadCbsFunction(),
    new TrimCbsFunction(),
    new LengthCbsFunction(),
    new LowerCbsFunction(),
    new UpperCbsFunction(),
    new CapitalizeCbsFunction(),
    new CbrCbsFunction(),
    new DecBoCbsFunction(),
    new DecBcCbsFunction(),
    new BoCbsFunction(),
    new BcCbsFunction(),
    new DisplayEscapedBracketOpenCbsFunction(),
    new DisplayEscapedBracketCloseCbsFunction(),
    new DisplayEscapedAngleBracketOpenCbsFunction(),
    new DisplayEscapedAngleBracketCloseCbsFunction(),
    new DisplayEscapedColonCbsFunction(),
    new DisplayEscapedSemicolonCbsFunction(),
    new UnicodeEncodeCbsFunction(),
    new UnicodeDecodeCbsFunction(),
    new UCbsFunction(),
    new UeCbsFunction(),
    new HashCbsFunction(),
    new FromHexCbsFunction(),
    new ToHexCbsFunction(),
    new XorCbsFunction(),
    new XorDecryptCbsFunction(),
    new CryptCbsFunction(),
    new ReverseCbsFunction(),
    new TexCbsFunction(),
    new RubyCbsFunction(),
    new CodeblockCbsFunction(),
  ];
}
