import { buildTraitsTriggerDisplay } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";

export function isDefaultStandardTraitValue(
  descriptor: ProviderOptionDescriptor,
  value: string | boolean | undefined,
): boolean {
  if (descriptor.id === "fastMode") return value !== true;
  if (descriptor.id !== "serviceTier" && descriptor.id !== "cyberAccessProgram") return false;
  return value === "default" || value === "standard";
}

function filterHaloComposerTraitDescriptors(input: {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly reportedModelSelection?: ModelSelection | null | undefined;
}): ReadonlyArray<ProviderOptionDescriptor> {
  return input.descriptors.filter((descriptor) => {
    if (descriptor.id === "fastMode") {
      const value =
        getProviderOptionCurrentValue(
          descriptor,
          input.modelSelection,
          input.reportedModelSelection,
        ) ?? descriptor.currentValue;
      return !isDefaultStandardTraitValue(descriptor, value);
    }
    if (descriptor.id !== "serviceTier" && descriptor.id !== "cyberAccessProgram") return true;
    const value = getProviderOptionCurrentValue(
      descriptor,
      input.modelSelection,
      input.reportedModelSelection,
    );
    return !isDefaultStandardTraitValue(descriptor, value);
  });
}

export function buildHaloTraitsTriggerDisplay(
  ...[input, resolve]: Parameters<typeof buildTraitsTriggerDisplay>
) {
  const descriptors = filterHaloComposerTraitDescriptors(input);
  return buildTraitsTriggerDisplay({ ...input, descriptors }, resolve);
}

export function composerTraitsLabel(
  ...[input, resolve]: Parameters<typeof buildTraitsTriggerDisplay>
) {
  return buildHaloTraitsTriggerDisplay(input, resolve).label;
}
