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
import { geminiVoice, openaiVoice, type PhoneVoiceProvider } from "../voice-input/phoneVoice.halo";
import { SettingsSection } from "./components/SettingsSection";

const isApiKey = Schema.is(CloudSpeechApiKey);

// Product and company names stay English.
const PROVIDERS = {
  gemini: {
    voice: geminiVoice,
    name: "Gemini",
    company: "Google",
    model: "Gemini Transcribe",
    console: "Google AI Studio",
    keyUrl: "https://aistudio.google.com/apikey",
    smartCleanup: true,
  },
  openai: {
    voice: openaiVoice,
    name: "OpenAI",
    company: "OpenAI",
    model: "GPT Transcribe",
    console: "OpenAI Platform",
    keyUrl: "https://platform.openai.com/api-keys",
    smartCleanup: false,
  },
} as const;

type PhoneProvider = keyof typeof PROVIDERS;

function useStorageAlert(name: string) {
  const gt = useGT();
  return (commit: () => void) => {
    try {
      commit();
      return true;
    } catch {
      Dialog.alert(
        gt`Could not save the ${{ provider: name }} setting`,
        gt`Check device storage and try again.`,
      );
      return false;
    }
  };
}

function useEnableProvider({ name, voice }: { name: string; voice: PhoneVoiceProvider }) {
  const store = useStorageAlert(name);
  return () =>
    store(() => {
      // Clear any environment grant and other provider first; only one destination may be armed.
      chooseVoiceDestination(null);
      voice.enable();
    });
}

/** A provider's row in Transcribe on. Recordings go from this phone straight to it. */
export function PhoneVoiceChoice({
  provider,
  suppressed,
  onChoose,
}: {
  provider: PhoneProvider;
  /** Another destination's sheet is open, so this one doesn't show as chosen. */
  suppressed: boolean;
  onChoose: () => void;
}) {
  const gt = useGT();
  const { voice, name, company, model } = PROVIDERS[provider];
  const settings = useAtomValue(voice.atom);
  const selected = settings?.enabled === true && !suppressed;
  const [sheet, setSheet] = useState(false);
  const enable = useEnableProvider(PROVIDERS[provider]);
  return (
    <>
      <ListChoiceRow
        label={name}
        description={
          settings
            ? gt`Send finished recordings from this phone to ${{ company }}.`
            : gt`Add your ${{ provider: name }} API key to transcribe with ${{ company }}.`
        }
        selected={selected}
        separated
        onPress={() => {
          if (selected) return;
          onChoose();
          if (!settings) return setSheet(true);
          Dialog.confirm({
            title: gt`Send microphone audio to ${{ company }}?`,
            message: gt`Finished recordings go straight from this phone to ${{ model }} using your API key. Select This device to stop sharing.`,
            confirmText: gt`Use ${{ provider: name }}`,
            onConfirm: () => void enable(),
          });
        }}
      />
      {sheet && <PhoneKeySheet provider={provider} enable onClose={() => setSheet(false)} />}
    </>
  );
}

/** Settings for a saved key, so it can be removed even while another destination is chosen. */
export function PhoneVoiceSection({ provider }: { provider: PhoneProvider }) {
  const gt = useGT();
  const { voice, name, smartCleanup } = PROVIDERS[provider];
  const settings = useAtomValue(voice.atom);
  const [replacing, setReplacing] = useState(false);
  const store = useStorageAlert(name);
  if (!settings) return null;
  return (
    <>
      <SettingsSection title={name}>
        {smartCleanup ? (
          <ListToggleRow
            label={gt`Smart cleanup`}
            description={gt`Removes filler words and applies spoken corrections. It may also act on phrases like “delete the last sentence.”`}
            value={settings.smart}
            onValueChange={(smart) => void store(() => voice.setSmart(smart))}
          />
        ) : null}
        <View className={smartCleanup ? "border-t border-border-subtle" : undefined}>
          <ListActionRow label={gt`Replace API key`} onPress={() => setReplacing(true)} />
        </View>
        <View className="border-t border-border-subtle">
          <ListActionRow
            tone="danger"
            label={gt`Remove API key`}
            onPress={() =>
              Dialog.confirm({
                title: gt`Remove the ${{ provider: name }} API key from this phone?`,
                ...(settings.enabled
                  ? { message: gt`Dictation switches back to This device.` }
                  : {}),
                confirmText: gt`Remove key`,
                destructive: true,
                onConfirm: () => void store(voice.removeKey),
              })
            }
          />
        </View>
      </SettingsSection>
      {replacing && (
        <PhoneKeySheet provider={provider} enable={false} onClose={() => setReplacing(false)} />
      )}
    </>
  );
}

function PhoneKeySheet({
  provider,
  enable,
  onClose,
}: {
  provider: PhoneProvider;
  enable: boolean;
  onClose: () => void;
}) {
  const gt = useGT();
  const { voice, name, company, model, console: product, keyUrl } = PROVIDERS[provider];
  const [draft, setDraft] = useState("");
  const [checking, setChecking] = useState(false);
  const store = useStorageAlert(name);
  const enableProvider = useEnableProvider(PROVIDERS[provider]);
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
    const result = await voice
      .verifyKey(key, controller.signal)
      .catch(() => "unreachable" as const);
    if (controller.signal.aborted) return;
    setChecking(false);
    if (result !== "valid") {
      Dialog.alert(
        gt`Could not use this API key`,
        result === "rejected"
          ? gt`${{ company }} rejected this key. Check that you copied all of it.`
          : result === "model-unavailable"
            ? gt`This key can’t use ${{ model }}. Check its project in ${{ product }}.`
            : gt`Couldn’t reach ${{ company }}. Check your connection and try again.`,
      );
      return;
    }
    if (!store(() => voice.saveKey(key))) return;
    if (enable) enableProvider();
    onClose();
  };
  return (
    <Sheet title={gt`${{ provider: name }} API key`} onClose={onClose} dismissDisabled={checking}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
      >
        <Text className="px-2 text-sm text-foreground-muted">
          {gt`Finished recordings go straight from this phone to ${{ company }}, billed to this key. The key is stored only on this phone.`}
        </Text>
        <ListSection
          title={gt`API key`}
          footer={draft && !valid ? gt`Enter a valid API key.` : undefined}
        >
          <View className="px-4 py-3">
            <TextInput
              accessibilityLabel={gt`${{ provider: name }} API key`}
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
            label={enable ? gt`Save and use ${{ provider: name }}` : gt`Save key`}
            loading={checking}
            disabled={!valid}
            onPress={() => void submit()}
          />
          <View className="border-t border-border-subtle">
            <ListActionRow
              label={gt`Get a key in ${{ product }}`}
              disabled={checking}
              onPress={() => void Linking.openURL(keyUrl)}
            />
          </View>
        </ListSection>
      </ScrollView>
    </Sheet>
  );
}
