/** 目的ごとの始め方（FR-52）。モデルの名前は持たない。 */
import type { Preset } from '#contracts/dto';
import file from '../../../resources/presets.json' with { type: 'json' };

export const PRESETS = file.items as readonly Preset[];
export const PRESET_VERSION: string = file.version;
