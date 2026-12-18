import { buildTraitsTriggerDisplay } from "@t3tools/client-runtime/model-traits";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";

export function composerTraitsLabel(
  ...[input, resolve]: Parameters<typeof buildTraitsTriggerDisplay>
) {
  const descriptors = input.descriptors.filter((descriptor) => {
    if (descriptor.id === "fastMode") return descriptor.currentValue === true;
    if (descriptor.id !== "serviceTier" && descriptor.id !== "cyberAccessProgram") return true;
    const value = getProviderOptionCurrentValue(
      descriptor,
      input.modelSelection,
      input.reportedModelSelection,
    );
    return value !== "default" && value !== "standard";
  });
  return buildTraitsTriggerDisplay({ ...input, descriptors }, resolve).label;
}
