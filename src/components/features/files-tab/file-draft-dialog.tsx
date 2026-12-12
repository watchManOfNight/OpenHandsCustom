import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";
import { ModalBackdrop } from "#/components/shared/modals/modal-backdrop";
import {
  ModalBody,
  MODAL_MAX_WIDTH_VIEWPORT,
} from "#/components/shared/modals/modal-body";
import { BrandButton } from "#/components/features/settings/brand-button";

export function FileDraftDialog({
  path,
  saving,
  error,
  onCancel,
  onDiscard,
  onSave,
}: {
  path: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onDiscard: () => void;
  onSave?: () => void;
}) {
  const { t } = useTranslation("openhands");
  const title = onSave
    ? t(I18nKey.FILES$SAVE_BEFORE_CLOSE, { path })
    : t(I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD_PROMPT);
  return (
    <ModalBackdrop
      onClose={onCancel}
      aria-label={title}
      closeOnEscape={!saving}
      closeOnBackdropClick={!saving}
    >
      <ModalBody className={MODAL_MAX_WIDTH_VIEWPORT}>
        <h2 className="w-full break-all font-medium">{title}</h2>
        {!onSave && (
          <p className="w-full break-all text-sm text-muted">{path}</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex w-full flex-wrap justify-end gap-2">
          <BrandButton
            type="button"
            variant="secondary"
            testId="file-close-cancel"
            isDisabled={saving}
            onClick={onCancel}
          >
            {t(I18nKey.BUTTON$CANCEL)}
          </BrandButton>
          <BrandButton
            type="button"
            variant={onSave ? "secondary" : "danger"}
            testId="file-close-discard"
            isDisabled={saving}
            onClick={onDiscard}
          >
            {t(
              onSave
                ? I18nKey.FILES$DONT_SAVE
                : I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD,
            )}
          </BrandButton>
          {onSave && (
            <BrandButton
              type="button"
              variant="primary"
              testId="file-close-save"
              isDisabled={saving}
              onClick={onSave}
            >
              {t(I18nKey.BUTTON$SAVE)}
            </BrandButton>
          )}
        </div>
      </ModalBody>
    </ModalBackdrop>
  );
}
