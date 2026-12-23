import { useAtomValue } from "@effect/atom-react";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Linking, ScrollView, TextInput, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Sheet } from "../../components/ui/Sheet";
import { chooseVoiceDestination } from "../voice-input/voiceDestination";
import {
  enableGeminiVoice,
  geminiVoiceAtom,
  removeGeminiKey,
  saveGeminiKey,
  setGeminiSmart,
  verifyGeminiKey,
} from "../voice-input/geminiVoice.halo";
import { SettingsSection } from "./components/SettingsSection";

const KEY_URL = "https://aistudio.google.com/apikey";
const isApiKey = Schema.is(CloudSpeechApiKey);

function useStorageAlert() {
  const gt = useGT();
  return (commit: () => void) => {
    try {
      commit();
      return true;
    } catch {
      Dialog.alert(
        gt`Could not save the ${{ provider: "Gemini" }} setting`,
        gt`Check device storage and try again.`,
      );
      return false;
    }
  };
}

function useEnableGemini() {
  const store = useStorageAlert();
  return () =>
    store(() => {
      // Clear any environment grant first; only one destination may be armed.
      chooseVoiceDestination(null);
      enableGeminiVoice();
    });
}

/** The Gemini row in Transcribe on. Recordings go from this phone straight to Google. */
export function GeminiVoiceChoice({
  selected,
  onChoose,
}: {
  selected: boolean;
  onChoose: () => void;
}) {
  const gt = useGT();
  const settings = useAtomValue(geminiVoiceAtom);
  const [sheet, setSheet] = useState<"enable" | "replace" | null>(null);
  const enableGemini = useEnableGemini();
  return (
    <>
      <ListChoiceRow
        // oxlint-disable-next-line t3code/no-untranslated-copy -- product name stays English
        label="Gemini"
        description={
          settings
            ? gt`Send finished recordings from this phone to Google.`
            : gt`Add your ${{ provider: "Gemini" }} API key to transcribe with Google.`
        }
        selected={selected}
        separated
        onPress={() => {
          if (selected) return;
          onChoose();
          if (!settings) return setSheet("enable");
          Dialog.confirm({
            title: gt`Send microphone audio to Google?`,
            message: gt`Finished recordings go straight from this phone to ${{ model: "Gemini Transcribe" }} using your API key. Select This device to stop sharing.`,
            confirmText: gt`Use ${{ provider: "Gemini" }}`,
            onConfirm: () => void enableGemini(),
          });
        }}
      />
      {sheet && <GeminiKeySheet enable={sheet === "enable"} onClose={() => setSheet(null)} />}
    </>
  );
}

/** Settings for a saved Gemini key, so it can be removed even while another destination is chosen. */
export function GeminiVoiceSection() {
  const gt = useGT();
  const settings = useAtomValue(geminiVoiceAtom);
  const [replacing, setReplacing] = useState(false);
  const store = useStorageAlert();
  if (!settings) return null;
  return (
    <>
      {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name stays English */}
      <SettingsSection title="Gemini">
        <ListToggleRow
          label={gt`Smart cleanup`}
          description={gt`Removes filler words and applies spoken corrections. It may also act on phrases like “delete the last sentence.”`}
          value={settings.smart}
          onValueChange={(smart) => void store(() => setGeminiSmart(smart))}
        />
        <View className="border-t border-border-subtle">
          <ListActionRow label={gt`Replace API key`} onPress={() => setReplacing(true)} />
        </View>
        <View className="border-t border-border-subtle">
          <ListActionRow
            tone="danger"
            label={gt`Remove API key`}
            onPress={() =>
              Dialog.confirm({
                title: gt`Remove the ${{ provider: "Gemini" }} API key from this phone?`,
                ...(settings.enabled
                  ? { message: gt`Dictation switches back to This device.` }
                  : {}),
                confirmText: gt`Remove key`,
                destructive: true,
                onConfirm: () => void store(removeGeminiKey),
              })
            }
          />
        </View>
      </SettingsSection>
      {replacing && <GeminiKeySheet enable={false} onClose={() => setReplacing(false)} />}
    </>
  );
}

function GeminiKeySheet({ enable, onClose }: { enable: boolean; onClose: () => void }) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [checking, setChecking] = useState(false);
  const store = useStorageAlert();
  const enableGemini = useEnableGemini();
  const check = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the in-flight key check request on unmount, so a closed sheet never saves or enables a key
  useEffect(() => () => check.current?.abort(), []);
  const key = draft.trim();
  const valid = isApiKey(key);
  const submit = async () => {
    if (!valid || checking) return;
    setChecking(true);
    const controller = new AbortController();
    check.current = controller;
    const result = await verifyGeminiKey(key, controller.signal).catch(
      () => "unreachable" as const,
    );
    if (controller.signal.aborted) return;
    setChecking(false);
    if (result !== "valid") {
      Dialog.alert(
        gt`Could not use this API key`,
        result === "rejected"
          ? gt`Google rejected this key. Check that you copied all of it.`
          : result === "model-unavailable"
            ? gt`This key can’t use ${{ model: "Gemini Transcribe" }}. Check its project in Google AI Studio.`
            : gt`Couldn’t reach Google. Check your connection and try again.`,
      );
      return;
    }
    if (!store(() => saveGeminiKey(key))) return;
    if (enable) enableGemini();
    onClose();
  };
  return (
    <Sheet
      title={gt`${{ provider: "Gemini" }} API key`}
      onClose={onClose}
      dismissDisabled={checking}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
      >
        <Text className="px-2 text-sm text-foreground-muted">
          {gt`Finished recordings go straight from this phone to Google, billed to this key. The key is stored only on this phone.`}
        </Text>
        <ListSection
          title={gt`API key`}
          footer={draft && !valid ? gt`Enter a valid API key.` : undefined}
        >
          <View className="px-4 py-3">
            <TextInput
              accessibilityLabel={gt`${{ provider: "Gemini" }} API key`}
              placeholder={gt`API key`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              maxLength={4096}
              editable={!checking}
              returnKeyType="done"
              onSubmitEditing={() => void submit()}
              value={draft}
              onChangeText={setDraft}
              className="rounded-lg bg-background px-3 py-2 text-foreground"
            />
          </View>
        </ListSection>
        <ListSection>
          <ListActionRow
            label={enable ? gt`Save and use ${{ provider: "Gemini" }}` : gt`Save key`}
            loading={checking}
            disabled={!valid}
            onPress={() => void submit()}
          />
          <View className="border-t border-border-subtle">
            <ListActionRow
              label={gt`Get a key in ${{ product: "Google AI Studio" }}`}
              disabled={checking}
              onPress={() => void Linking.openURL(KEY_URL)}
            />
          </View>
        </ListSection>
      </ScrollView>
    </Sheet>
  );
}
