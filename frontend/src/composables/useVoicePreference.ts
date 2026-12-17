import { onBeforeUnmount, ref } from "vue";
import { errMsg } from "@/api/client";
import { getVoiceOptions } from "@/api/software";
import type { RequirementBrief, VoiceOptions, VoicePreference } from "@/types";

export function useVoicePreference(showToast: (message: string) => void) {
  let disposed = false;
  /** 走「产品版本 JSON」分支时，生成前先让用户确定唤醒词/音色/开机播报 */
  const voiceDialog = ref<{
    options: VoiceOptions;
    resolve: (voice: VoicePreference | null) => void;
  } | null>(null);

  type VoiceGate = { proceed: boolean; voice?: VoicePreference };

  async function collectVoicePreference(brief: RequirementBrief): Promise<VoiceGate> {
    let options: VoiceOptions;
    try {
      options = await getVoiceOptions(brief.id);
    } catch (err) {
      showToast(errMsg(err));
      return { proceed: false };
    }
    if (disposed || voiceDialog.value) return { proceed: false };
    if (!options.required) return { proceed: true };
    return new Promise<VoiceGate>((resolve) => {
      voiceDialog.value = {
        options,
        resolve: (voice) => {
          voiceDialog.value = null;
          resolve(voice ? { proceed: true, voice } : { proceed: false });
        },
      };
    });
  }

  function submitVoice(voice: VoicePreference) {
    voiceDialog.value?.resolve(voice);
  }

  function cancelVoice() {
    voiceDialog.value?.resolve(null);
  }

  onBeforeUnmount(() => {
    disposed = true;
    cancelVoice();
  });
  return { voiceDialog, collectVoicePreference, submitVoice, cancelVoice };
}
