<script setup lang="ts">
import {
  onMounted,
  onUnmounted,
  ref,
  computed,
  inject,
  Ref,
  getCurrentInstance,
} from "vue";
import { useI18n } from "vue-i18n";
import {
  AutomationErrorTypeToMessage,
  AutomationErrorType,
} from "../automation_errors";
import { isCertRelatedReportData } from "../cert_diagnostics";
import CydAPIClient from "../../../cyd-api-client";
import { PostAutomationErrorReportAPIRequest } from "../../../cyd-api-client";
import Modal from "bootstrap/js/dist/modal";
import { ErrorReport } from "../../../shared_types";

const { t } = useI18n();

const emit = defineEmits(["hide"]);
const hide = () => {
  emit("hide");
};

// Get the global emitter
const vueInstance = getCurrentInstance();
const emitter = vueInstance?.appContext.config.globalProperties.emitter;

const automationErrorReportModal = ref<HTMLElement | null>(null);
let modalInstance: Modal | null = null;

const apiClient = inject("apiClient") as Ref<CydAPIClient>;

// Automation error fields
const includeSensitiveData = ref(false);
const errorReports = ref<ErrorReport[]>([]);

const errorReportType = (i: number) => {
  if (
    errorReports.value[i] &&
    AutomationErrorTypeToMessage[
      errorReports.value[i].errorReportType as AutomationErrorType
    ] !== null
  ) {
    return AutomationErrorTypeToMessage[
      errorReports.value[i].errorReportType as AutomationErrorType
    ];
  }
  return "Automation error";
};

const parseReportData = (i: number): Record<string, unknown> | null => {
  const raw = errorReports.value[i]?.errorReportData;
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const errorReportData = (i: number) => {
  const data = parseReportData(i);
  if (data) {
    console.log("errorReportData", errorReports.value[i].errorReportData);
    return data;
  }
  return "";
};

// True when any shown report looks like a certificate failure, meaning the
// user should see the encrypted-connection guidance rather than nothing.
const hasCertFailureReport = computed(() =>
  errorReports.value.some((_, i) =>
    isCertRelatedReportData(parseReportData(i)),
  ),
);

const sensitiveContextData = (i: number) => {
  if (errorReports.value[i].sensitiveContextData) {
    return JSON.parse(errorReports.value[i].sensitiveContextData);
  }
  return "";
};

// User description

const userDescription = ref("");

const onUserDescriptionChange = (_event: Event) => {
  for (let i = 0; i < errorReports.value.length; i++) {
    if (errorReports.value[i]) {
      const errorReportData = JSON.parse(errorReports.value[i].errorReportData);
      errorReportData.userDescription = userDescription.value;
      errorReports.value[i].errorReportData = JSON.stringify(errorReportData);
    }
  }
};

const showDetailsLabel = ref(t("errorReport.showInformation"));
const showDetails = ref(false);

const toggleShowDetails = () => {
  showDetails.value = !showDetails.value;
  if (showDetails.value) {
    showDetailsLabel.value = t("errorReport.hideInformation");
  } else {
    showDetailsLabel.value = t("errorReport.showInformation");
  }
};

const shouldRetry = async () => {
  if (errorReports.value.length == 0) {
    console.error("No details provided for automation error report");
    return;
  }
  const accountID = errorReports.value[0].accountID;

  // If this is a manual action, instead of retrying, we should just resume
  if (
    errorReports.value[0].errorReportType ==
    AutomationErrorType.X_manualBugReport
  ) {
    emitter.emit(`automation-error-${accountID}-resume`);
    return;
  }

  if (
    await window.electron.showQuestion(
      t("errorReport.retryQuestion"),
      t("errorReport.retry"),
      t("common.cancel"),
    )
  ) {
    console.log("emitting:", `automation-error-${accountID}-retry`);
    emitter.emit(`automation-error-${accountID}-retry`);
  } else {
    console.log("emitting:", `automation-error-${accountID}-cancel`);
    emitter.emit(`automation-error-${accountID}-cancel`);
  }
};

const submitReport = async () => {
  if (errorReports.value.length == 0) {
    await window.electron.showError(t("errorReport.error.noDetails"));
    hide();
    await shouldRetry();
    return;
  }

  isSubmitting.value = true;

  // Get the account ID
  const accountID = errorReports.value[0].accountID;

  // Are we logged in?
  const authenticated = await apiClient.value.ping();

  for (let i = 0; i < errorReports.value.length; i++) {
    submittingIndex.value++;

    // Build the data object
    let data: PostAutomationErrorReportAPIRequest = {
      app_version: errorReports.value[i].appVersion,
      client_platform: errorReports.value[i].clientPlatform,
      account_type: errorReports.value[i].accountType,
      error_report_type: errorReports.value[i].errorReportType,
      error_report_data: JSON.parse(errorReports.value[i].errorReportData),
    };
    if (includeSensitiveData.value) {
      data = {
        ...data,
        account_username: errorReports.value[i].accountUsername,
        screenshot_data_uri: errorReports.value[i].screenshotDataURI,
        sensitive_context_data: JSON.parse(
          errorReports.value[i].sensitiveContextData,
        ),
      };
    }

    // Post the report
    const postAutomationErrorReportResp =
      await apiClient.value.postAutomationErrorReport(data, authenticated);
    if (
      postAutomationErrorReportResp !== true &&
      postAutomationErrorReportResp !== false &&
      postAutomationErrorReportResp.error
    ) {
      console.error(
        "Error posting automation error report:",
        postAutomationErrorReportResp.message,
      );
      await window.electron.showError(t("errorReport.error.submissionError"));
    } else {
      await window.electron.database.updateErrorReportSubmitted(
        errorReports.value[i].id,
      );
    }
  }

  // Dismiss any error reports that failed
  await window.electron.database.dismissNewErrorReports(accountID);

  hide();
  await shouldRetry();
};

const doNotSubmitReport = async () => {
  // Dismiss the error reports
  const accountID = errorReports.value[0].accountID;
  await window.electron.database.dismissNewErrorReports(accountID);

  console.log("Skipping submission of automation error report");
  hide();
  await shouldRetry();
};

const isSubmitting = ref(false);
const submittingIndex = ref(0);

onMounted(async () => {
  const modalElement = automationErrorReportModal.value;
  if (modalElement) {
    modalInstance = new Modal(modalElement);
    modalInstance.show();

    // The 'hidden.bs.modal' event is triggered when when the user clicks outside the modal
    modalElement.addEventListener("hidden.bs.modal", () => {
      hide();
    });
  }

  isSubmitting.value = false;
  submittingIndex.value = 0;

  // Load the errors
  const accountIDString = localStorage.getItem("automationErrorAccountID");
  if (accountIDString == null) {
    console.error("No account ID provided for automation error report");
    return;
  }
  const accountID = parseInt(accountIDString);
  errorReports.value =
    await window.electron.database.getNewErrorReports(accountID);

  // Get default for includeSensitiveDataInAutomationErrorReports
  const includeSensitiveDataInAutomationErrorReports =
    await window.electron.database.getConfig(
      "includeSensitiveDataInAutomationErrorReports",
    );
  if (includeSensitiveDataInAutomationErrorReports == null) {
    // Default to true
    await window.electron.database.setConfig(
      "includeSensitiveDataInAutomationErrorReports",
      "true",
    );
    includeSensitiveData.value = true;
  } else {
    includeSensitiveData.value =
      includeSensitiveDataInAutomationErrorReports == "true";
  }
});

onUnmounted(() => {
  if (automationErrorReportModal.value && modalInstance) {
    automationErrorReportModal.value.removeEventListener(
      "hidden.bs.modal",
      hide,
    );
  }
});
</script>

<template>
  <div
    id="automationErrorReportModal"
    ref="automationErrorReportModal"
    class="modal fade"
    role="dialog"
    aria-labelledby="automationErrorReportModalLabel"
    aria-hidden="true"
  >
    <div
      class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable"
      role="document"
    >
      <div class="modal-content">
        <div class="modal-header">
          <h4 class="modal-title">{{ t("errorReport.title") }}</h4>
          <button
            type="button"
            class="btn-close"
            data-bs-dismiss="modal"
            aria-label="Close"
            @click="doNotSubmitReport"
          />
        </div>
        <div class="modal-body">
          <div class="d-flex flex-column">
            <div>
              <h5 v-if="errorReports.length == 1" class="mb-3">
                {{ errorReportType(0) }}
              </h5>
              <h5 v-else>
                {{
                  t("errorReport.errorsOccurred", {
                    count: errorReports.length.toLocaleString(),
                  })
                }}
              </h5>
              <div
                v-if="hasCertFailureReport"
                class="alert alert-warning py-2 small"
                role="alert"
              >
                {{ t("errorReport.certGuidance") }}
              </div>
              <div class="mb-3">
                <textarea
                  v-model="userDescription"
                  class="form-control w-100"
                  :placeholder="t('errorReport.describePlaceholder')"
                  :aria-label="t('errorReport.describeLabel')"
                  @input="onUserDescriptionChange"
                />
              </div>
              <div class="mb-3 form-check">
                <input
                  id="includeSensitiveData"
                  v-model="includeSensitiveData"
                  type="checkbox"
                  class="form-check-input"
                />
                <label class="form-check-label" for="includeSensitiveData">
                  <strong>{{ t("errorReport.sendExtraDetails") }}</strong>
                  {{ t("errorReport.sendExtraDetailsDescription") }}
                </label>
              </div>
              <p>
                {{ t("errorReport.moreInfoHelpful") }}
              </p>
              <div>
                <p>
                  <a href="#" class="toggle-details" @click="toggleShowDetails">
                    <template v-if="showDetails">
                      <i class="fa-solid fa-angle-down" />
                    </template>
                    <template v-else>
                      <i class="fa-solid fa-angle-right" />
                    </template>
                    {{ showDetailsLabel }}
                  </a>
                </p>
                <div v-if="showDetails">
                  <template
                    v-for="(errorReport, i) in errorReports"
                    :key="errorReport.id"
                  >
                    <div
                      v-if="errorReports.length > 1"
                      class="text-center fw-bold"
                    >
                      {{
                        t("errorReport.errorOf", {
                          current: i + 1,
                          total: errorReports.length,
                        })
                      }}
                    </div>
                    <ul class="details">
                      <li>
                        <label>{{ t("errorReport.errorType") }}</label>
                        <span>{{ errorReportType(i) }}</span>
                      </li>
                      <li>
                        <label>{{ t("errorReport.appVersion") }}</label>
                        <span>
                          {{
                            t("errorReport.appVersionFor", {
                              version: errorReport.appVersion,
                              platform: errorReport.clientPlatform,
                            })
                          }}
                        </span>
                      </li>
                      <li>
                        <label>{{ t("errorReport.accountType") }}</label>
                        <span>{{ errorReport.accountType }}</span>
                      </li>
                      <li v-if="includeSensitiveData && errorReport !== null">
                        <label>{{ t("errorReport.username") }}</label>
                        <span>{{ errorReport.accountUsername }}</span>
                      </li>
                      <li v-if="errorReportData(i) != ''">
                        <label>Details:</label>
                        <pre>{{ errorReportData(i) }}</pre>
                      </li>
                      <li
                        v-if="
                          includeSensitiveData &&
                          sensitiveContextData(i) != '' &&
                          sensitiveContextData(i) != '{}'
                        "
                      >
                        <label>Context:</label>
                        <pre>{{ sensitiveContextData(i) }}</pre>
                      </li>
                      <li
                        v-if="
                          includeSensitiveData &&
                          errorReport.screenshotDataURI != ''
                        "
                      >
                        <div class="screenshot text-center">
                          <img
                            :src="errorReport.screenshotDataURI"
                            alt="Screenshot of the embedded browser"
                          />
                        </div>
                      </li>
                    </ul>
                  </template>
                </div>
                <div v-else class="error-avatar text-center">
                  <img
                    src="/assets/cyd-omgkevin.svg"
                    class="mb-3"
                    alt="Cyd Error Message"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <div class="d-flex justify-content-between w-100">
            <button
              type="button"
              class="btn btn-outline-danger"
              :disabled="isSubmitting"
              @click="doNotSubmitReport"
            >
              <i class="fa-solid fa-thumbs-down" />
              Don't Submit Report
            </button>
            <button
              type="submit"
              class="btn btn-primary"
              :disabled="isSubmitting"
              @click="submitReport"
            >
              <i class="fa-solid fa-thumbs-up" />
              <template v-if="isSubmitting">
                Submitting {{ submittingIndex }}...
              </template>
              <template v-else> Submit Report </template>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.error-avatar img {
  width: 180px;
  margin: 2rem;
}

.screenshot img {
  max-width: 100%;
  border: 3px solid #000;
}

a.toggle-details {
  text-decoration: none;
}

ul.details {
  list-style-type: none;
  padding-left: 0;
  border: 1px solid #d0d0d0;
  border-radius: 0.5rem;
  padding: 1.5rem;
  background-color: #fafafa;
}

ul.details li {
  margin-bottom: 0.5rem;
}

ul.details li label {
  font-weight: bold;
  margin-right: 0.5rem;
}

pre {
  font-size: 0.8rem;
  color: #666;
}

.w-100 {
  width: 100% !important;
}
</style>
