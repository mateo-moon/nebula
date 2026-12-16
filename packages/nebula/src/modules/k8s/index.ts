/**
 * Kubernetes modules for deploying common infrastructure components.
 */

export { EnvoyGateway, type EnvoyGatewayConfig } from "./envoy/gateway";
export { EnvoyHttpGateway, type EnvoyHttpGatewayConfig } from "./envoy/http-gateway";
export { EnvoyGatewayNlb, envoyProxySelector, type EnvoyGatewayNlbConfig } from "./envoy/nlb";
export { EnvoyTcpProxy, measuredFragments, measuredProxy } from "./envoy";
export type { EnvoyTcpProxyConfig, EnvoyTcpRoute, EnvoyTlsFiles } from "./envoy";

export { Trustee, TngTrustee, trusteePolicies, tngTrusteeClientPlan } from "./trustee";
export type { TrusteeConfig, TngTrusteeConfig, TrusteeNetworkConfig, TrusteeSnpIdentity,
  TrusteeResourceAdmission, TrusteePolicies } from "./trustee";

export { Crossplane, crossplaneKubernetesProviderSubject } from "./crossplane";
export type {
  CrossplaneConfig,
  ArgoCdProviderOptions,
  KubernetesProviderOptions,
  KubernetesProviderRbacOptions,
} from "./crossplane";

export { CertManager } from "./cert-manager";
export { gatewayHttpRoutes, preissueGatewayCertificates, type GatewayTlsConfig, type GatewayTlsHost } from "./cert-manager/gateway";
export type { CertManagerConfig } from "./cert-manager";

export { Keda, kedaValues } from "./keda";
export type { KedaConfig } from "./keda";
export { GiteaEphemeralRunners, scaledJobSpec, queuedJobsUrl } from "./keda/gitea-runners";
export type { GiteaEphemeralRunnersConfig, GiteaRunnerPool } from "./keda/gitea-runners";

export {
  ClusterAutoscaler, clusterAutoscalerValues, clusterAutoscalerSubject, clusterAutoscalerWorkloadRbac,
} from "./cluster-autoscaler";
export type { ClusterAutoscalerConfig } from "./cluster-autoscaler";

export { ActionsRunnerController } from "./actions-runner-controller";
export { RegistryMirror, mirrorEndpoint } from "./registry-mirror";
export type { RegistryMirrorConfig } from "./registry-mirror";
export { RunnerJobRerun, runnerRerunSettings } from "./runner-rerun";
export type { RunnerJobRerunConfig, RunnerJobRerunGitea } from "./runner-rerun";
export type {
  ActionsRunnerControllerConfig,
  RunnerScaleSetConfig,
  RunnerScaleSetAuth,
  RunnerContainerMode,
  RunnerWorkVolumeClaim,
  RunnerResources,
  RunnerStorage,
  EphemeralStorage,
} from "./actions-runner-controller";

export { Kagent } from "./kagent";
export type {
  KagentConfig,
  KagentProvider,
  KagentHaConfig,
  KagentExternalPostgresConfig,
  KagentIngressConfig,
  KagentRbacConfig,
} from "./kagent";

// CRD helpers — typed builders for kagent.dev custom resources (Agent, ModelConfig, RemoteMCPServer, MCPServer).
export {
  defineAgent,
  modelConfig,
  remoteMcp,
  localMcp,
  agentTool,
  mcpTool,
  KAGENT_API_GROUP,
  KAGENT_API,
  KAGENT_WAVE,
} from "./kagent/crd";
export type {
  AgentToolEntry,
  AgentToolTarget,
  McpServerTool,
  DefineAgentOptions,
  ModelConfigOptions,
  RemoteMcpOptions,
  LocalMcpOptions,
} from "./kagent/crd";

// Tool name constants + gating lists for kagent-tool-server.
export {
  K8S_READ_TOOLS,
  HELM_READ_TOOLS,
  PROM_TOOLS,
  MISC_TOOLS,
  READ_ONLY_TOOLS,
  GATED_WRITE_TOOLS,
  GITHUB_READ_TOOLS,
  GITHUB_PROPOSE_TOOLS,
  GITHUB_GATED_TOOLS,
} from "./kagent/tools";

// Tiered ModelConfig helpers.
export {
  DEFAULT_MODEL_CONFIG,
  SUBAGENT_MODEL_CONFIG,
  SUBAGENT_MODEL,
  ORCHESTRATOR_MODEL_CONFIG,
  ORCHESTRATOR_MODEL,
  declareModelConfigs,
  declareOllamaModelConfig,
  type OllamaModelConfig,
  type ModelSecretRef,
} from "./kagent/models";

// DevOps agent topology — orchestrator → k8s-inspector / change-author / docs-agent.
export { declareAgents } from "./kagent/agents";
export type { DeclareAgentsOptions } from "./kagent/agents";

// Self-hosted github-mcp server.
export { declareGithubMcp, GITHUB_MCP } from "./kagent/mcp";

// Cluster-info MCP server (get_cluster_info + get_access_instructions) — baked into the
// devops-bridge image, run standalone as a streamable-http MCP the docs-agent calls.
export { declareClusterInfoMcp, CLUSTER_INFO_MCP } from "./kagent/mcp";
export type { GithubMcpConfig, ClusterInfoMcpConfig } from "./kagent/mcp";

// Developer OIDC kubeconfig ConfigMap (agent serves this to developers).
export { declareDevKubeconfig, type DevKubeconfigOptions } from "./kagent/access";

// Proactive bridges + comms bots (k8s-watch, alertmanager, telegram, matrix, github-webhook).
export { declareBridges, DEFAULT_BRIDGE_IMAGE, type BridgesConfig } from "./kagent/bridges";

// External ephemeral pgvector Postgres (emptyDir workaround for clusters with no StorageClass).
export {
  declareExternalPostgres,
  KAGENT_PG_URL,
  type ExternalPostgresOptions,
} from "./kagent/postgres";

export { ClusterApiOperator } from "./cluster-api-operator";
export type {
  ClusterApiOperatorConfig,
  ClusterApiOperatorAwsConfig,
  ClusterApiOperatorGcpConfig,
  ClusterApiOperatorHetznerConfig,
} from "./cluster-api-operator";

export { IngressNginx } from "./ingress-nginx";
export type {
  IngressNginxConfig,
  IngressNginxControllerConfig,
  ServiceType,
  ExternalTrafficPolicy,
} from "./ingress-nginx";

export { ExternalDns } from "./external-dns";
export type {
  ExternalDnsConfig,
  ExternalDnsProvider,
  ExternalDnsPolicy,
  ExternalDnsEnvVar,
  ExternalDnsCredentialsSecret,
} from "./external-dns";

export {
  CalicoWgRepair,
  CalicoWgRepairAlerts,
  calicoWireguardKsmValues,
} from "./calico-wg-repair";
export type {
  CalicoWgRepairConfig,
  CalicoWgRepairAlertsOptions,
  CalicoWgFamily,
} from "./calico-wg-repair";

export { PrometheusOperator, MemberMonitoring, promtailValues, grafanaOperatorKubeAuthValues } from "./prometheus-operator";
export type {
  PrometheusOperatorConfig,
  GrafanaOperatorKubeAuthConfig,
  ThanosConfig,
  PromtailClientConfig,
  PromtailValues,
  PrometheusRwIngressConfig,
  LokiPushIngressConfig,
  MemberMonitoringConfig,
  MemberRemoteWriteConfig,
  MonitoringDatasource,
  OperatorDatasourcesConfig,
} from "./prometheus-operator";

export { PrometheusOperatorCrds } from "./prometheus-operator/crds";
export type { PrometheusOperatorCrdsConfig } from "./prometheus-operator/crds";

export { GrafanaOperator, grafanaDatasource } from "./grafana-operator";
export type {
  GrafanaOperatorConfig,
  GrafanaOperatorInstance,
  GrafanaDatasourceConfig,
  GrafanaDatasourceSecret,
} from "./grafana-operator";

export {
  ArgoCd,
  ArgoCdClusterSyncSetup,
  ArgoCdClusterSync,
  ArgoCdAppTier,
  CAPI_IGNORE_DIFFERENCES,
  CAPI_CROSSPLANE_HEALTH_LUA,
  ARGOCD_IN_CLUSTER_SERVER,
} from "./argocd";
export type {
  ArgoCdConfig,
  ArgoCdProjectConfig,
  ArgoCdProjectDestination,
  ArgoCdClusterSyncConfig,
  ArgoCdAppTierConfig,
  ArgoCdAppOverride,
  ArgoCdAppTierDiscovery,
  ArgoCdAppTierRegistryDiscovery,
  ArgoCdAppTierAutoDiscovery,
  ArgoCdAppTierClustersDiscovery,
  ArgoCdAppTierClusterAppConfig,
  ArgoCdAppTierModule,
  ArgoCdAppTierPluginConfig,
  ArgoCdAppTierProjectConfig,
  ArgoCdAppTierSyncPolicyOverrides,
  ArgoCdSyncPolicyPreset,
  DexConfig,
  DexConnector,
  DexGithubConfig,
} from "./argocd";

export {
  Karmada,
  Cluster,
  KarmadaClusterRegistration,
  KarmadaCapiClusterRegistration,
  KarmadaCredentialSyncSetup,
  KarmadaCredentialSync,
  PropagationPolicy,
  ClusterPropagationPolicy,
  OverridePolicy,
  ClusterOverridePolicy,
} from "./karmada";
export type {
  KarmadaConfig,
  KarmadaClusterMode,
  KarmadaClusterSpec,
  KarmadaClusterProps,
  ClusterSyncMode,
  LocalSecretReference,
  ClusterTaint,
  ClusterAffinity,
  LabelSelector,
  Placement,
  ResourceSelector,
  OverrideRule,
  Overriders,
  PlaintextOverrider,
  ReplicaScheduling,
  SpreadConstraint,
  ClusterRegistrationConfig,
  CapiClusterRegistrationConfig,
  KarmadaCredentialSyncConfig,
  PropagationPolicyProps,
  PropagationPolicySpec,
  ClusterPropagationPolicyProps,
  OverridePolicyProps,
  ClusterOverridePolicyProps,
} from "./karmada";

export { Descheduler } from "./descheduler";
export type { DeschedulerConfig, DeschedulerKind } from "./descheduler";

export {
  ConfidentialContainers,
  RuntimeClasses,
} from "./confidential-containers";
export type {
  ConfidentialContainersConfig,
  K8sDistribution,
  TeeShimConfig,
  CustomContainerdConfig,
} from "./confidential-containers";

export {
  AttestedPullBroker,
  GuestEnvError,
  NEUTRAL_SEALED_STORAGE,
  NEUTRAL_WIRE,
  NEUTRAL_WORKLOAD_API,
  NriKeyInjector,
  STORAGE_CONTROL_DIR_ENV,
  STORAGE_LAYOUT_ENV,
  SealedDisks,
  VERIFIER_SOCKET_ENV,
  WIRE_PROFILE_ENV,
  WORKLOAD_API_ENV,
  WORKLOAD_SOCKET_ENV,
  adapterModeEnv,
  canonicalJson,
  confidentialGuestAssetUrl,
  defaultProvisionTemplate,
  digestImage,
  guestEnv,
  isDigestImage,
  provisionScript,
  pullBrokerAppraisalPolicy,
  pullBrokerPolicy,
  readConfidentialGuestAsset,
  readGuestEnv,
  runtimePathMounts,
  runtimePathsEnv,
  sealedDisksPlan,
  sealedStorageEnv,
  sha256Hex,
  storageLayoutEnv,
  validateDiskTable,
  wireProfileEnv,
  workloadApiEnv,
} from "./confidential-guests";
export type {
  AttestedPullBrokerProps,
  ConfidentialGuestAsset,
  DigestImage,
  DiskEntry,
  DiskSize,
  DiskTable,
  InitDataAdmission,
  KbsResourcePath,
  MeasurementAdmission,
  NriKeyBinding,
  NriKeyInjectorProps,
  ProvisionReference,
  ProvisionScriptProps,
  ProvisionTemplate,
  RetainedDisk,
  RetiredDisk,
  SealedDisk,
  SealedDiskRole,
  SealedDisksPlan,
  SealedDisksProps,
  SnpBrokerAdmission,
  GuestDeployment,
  GuestDeploymentEnv,
  GuestEnvReader,
  GuestEnvVar,
  GuestJsonObject,
  GuestJsonValue,
  GuestRecordFormat,
  GuestRuntimePaths,
  GuestStorageLayout,
  GuestStorageVolume,
  GuestVolumeClient,
  GuestVolumeExport,
  GuestVolumeMarker,
  GuestVolumeMount,
  GuestWireDocument,
  GuestWorkloadApi,
  GuestWorkloadApiNames,
  RuntimePathVolumes,
  WireDomains,
  WireNames,
  WirePayloadTypes,
  WireProfile,
  WireReleaseSet,
  WireValue,
} from "./confidential-guests";

export {
  ConfidentialGuestStack,
  GuestAdmissionFence,
  GuestLifecycle,
  GuestLogRetention,
  GuestServices,
  INIT_DATA_ANNOTATION,
  LIFECYCLE_CLAIM_PLACEHOLDER,
  LIFECYCLE_DATA_VOLUME,
  LIFECYCLE_SPEC_VERSIONS,
  LOG_RETENTION_COMMAND,
  SignedReleases,
  guestClaimPrefix,
  guestLifecycleSpec,
  initDataSha256,
  decodeGuestPolicy,
  replaceGuestPolicy,
  checkGeneratedGuestSettings,
  hardenGuestPolicy,
  snpGuestPolicyGuards,
  lifecycleIgnoreDifferences,
  lifecycleLabelKey,
  lifecycleNames,
  measuredGuest,
} from "./confidential-guests";
export type {
  ArgoIgnoreDifference,
  ConfidentialGuestComponent,
  ConfidentialGuestDisks,
  ConfidentialGuestKeyInjector,
  ConfidentialGuestPullBroker,
  ConfidentialGuestRoleContext,
  ConfidentialGuestStackContext,
  ConfidentialGuestStackProps,
  DsseEnvelope,
  GuestAdmissionFenceController,
  GuestAdmissionFenceGuest,
  GuestAdmissionFenceMessages,
  GuestAdmissionFenceNamespaceSelector,
  GuestAdmissionFenceProps,
  GuestHealthSignal,
  GuestIngressRule,
  GuestLifecycleCode,
  GuestLifecycleController,
  GuestLifecycleImage,
  GuestLifecycleImportedLedger,
  GuestLifecycleProps,
  GuestLifecycleRole,
  GuestLifecycleRollout,
  GuestLifecycleSpec,
  GuestLifecycleStage,
  GuestLifecycleWaves,
  GuestLogCollector,
  GuestLogRetentionCode,
  GuestLogRetentionImage,
  GuestLogRetentionProps,
  GuestLogScope,
  GuestPodManifest,
  GuestService,
  GuestServicesProps,
  MeasuredArtifact,
  DecodedGuestPolicy,
  GuestPolicyObject,
  GuestPolicyGuards,
  GuestPolicyHardening,
  ReleasePayloadTypes,
  SignedReleaseAuthority,
  SignedReleaseAuthorityStatus,
  SignedReleaseEnvelopes,
  SignedReleaseFormat,
  SignedReleasesProps,
} from "./confidential-guests";

export { ArgocdImageUpdater, configureArgocdPluginImageUpdate } from "./argocd-image-updater";
export type {
  ArgocdImageUpdaterConfig,
  ArgocdImageUpdaterRegistry,
  ArgocdPluginImageUpdateConfig,
} from "./argocd-image-updater";

export { CloudNativePg } from "./cloudnative-pg";
export type {
  CloudNativePgConfig,
  RemoteClusterConfig,
} from "./cloudnative-pg";

export { Longhorn } from "./longhorn";
export type {
  LonghornConfig,
  LonghornEncryptionConfig,
  LonghornBackupConfig,
} from "./longhorn";

export { AwsEbsCsiDriver } from "./aws-ebs-csi-driver";
export type {
  AwsEbsCsiDriverConfig,
  AwsEbsCsiDriverStorageClassConfig,
} from "./aws-ebs-csi-driver";

export { OpenEbsLvm } from "./openebs-lvm";
export type {
  OpenEbsLvmConfig,
  OpenEbsLvmStorageClass,
} from "./openebs-lvm";

export { CsiSnapshotController } from "./csi-snapshot-controller";
export type { CsiSnapshotControllerConfig } from "./csi-snapshot-controller";

export { Piraeus } from "./piraeus";
export { PiraeusEbsCredentials } from "./piraeus/ebs-credentials";
export type {
  PiraeusConfig,
  PiraeusEncryptionConfig,
  PiraeusStoragePoolConfig,
  PiraeusStorageClassConfig,
  PiraeusReplicationConfig,
  PiraeusSatelliteConfig,
} from "./piraeus";
export type { PiraeusEbsCredentialsConfig } from "./piraeus/ebs-credentials";

export { WireGuardMesh } from "./wireguard-mesh";
export type { WireGuardMeshConfig, WireGuardPeer } from "./wireguard-mesh";

export { ImagePullSecret } from "./image-pull-secret";
export type { ImagePullSecretConfig } from "./image-pull-secret";

export { Calico } from "./calico";
export { Cilium, CILIUM_WIREGUARD_PORT, IPV6_MIN_MTU } from "./cilium";
export { ciliumAlertRules } from "./cilium/alerts";
export type { CiliumConfig, CiliumIpamConfig, CiliumNodeIpv6Override, CiliumNodeIpv6OverridesConfig } from "./cilium";
export { CorednsV6Face } from "./coredns-v6-face";
export type { CorednsV6FaceOptions } from "./coredns-v6-face";
export {
  meshAddress,
  meshMonitorValues,
  KEEP_METRICS_PATH,
  NODE_FROM_POD,
  MeshServiceMonitor,
  MeshKubeProxyServiceMonitor,
  CiliumMeshMonitors,
} from "./mesh-scrape";
export type { CiliumMeshMonitorsOptions } from "./mesh-scrape";
export type {
  MeshFamily,
  MeshCni,
  MeshTarget,
  MeshServiceMonitorOptions,
  MeshKubeProxyServiceMonitorOptions,
} from "./mesh-scrape";
export {
  CrossplaneObservability,
  kubeStateMetricsValues,
} from "./crossplane-observability";
export type {
  CrossplaneObservabilityOptions,
  CrossplaneWatchedKind,
} from "./crossplane-observability";
export type { CalicoConfig } from "./calico";

export { Platform } from "./platform";
export type { PlatformConfig } from "./platform";

export {
  PvcAutoresizer,
  PVC_AUTORESIZER_NAMESPACE,
  PVC_AUTORESIZER_RELEASE,
  PVC_AUTORESIZER_CHART_VERSION,
  PVC_AUTORESIZER_CHART_REPOSITORY,
  PVC_AUTORESIZER_PROMETHEUS_URL,
} from "./pvc-autoresizer";
export type { PvcAutoresizerConfig } from "./pvc-autoresizer";

export { confidentialProject } from "./argocd/confidential-project";
export type { ConfidentialProjectConfig } from "./argocd/confidential-project";
export { workloadWorker, applyClusterResourcePolicy, WORKLOAD_OWNER } from "./argocd/worker-policy";
export type { WorkerResourcePolicyOptions } from "./argocd/worker-policy";

export { applyWorkloadAppPolicy } from "./argocd/app-policy";
export { CiliumNodeRegistration } from "./cilium/node-registration";
export type { CiliumNodeRegistrationConfig } from "./cilium/node-registration";
export * from "./host-reconciliation";
export { OAuth2Proxy } from "./oauth2-proxy";
export type { OAuth2ProxyConfig } from "./oauth2-proxy";
export { Ollama } from "./ollama";
export type { OllamaConfig } from "./ollama";
export {
  Kyverno, KyvernoPolicy, kyvernoValues,
  KYVERNO_CHART_VERSION, KYVERNO_CHART_REPOSITORY,
} from "./kyverno";
export type {
  KyvernoConfig, KyvernoPolicyConfig, KyvernoRbacRule, KyvernoController,
} from "./kyverno";

export * from "./kubernetes-access";
export { EnvoyJwtProxy } from "./envoy/jwt-proxy";
export type { EnvoyJwtProxyConfig } from "./envoy/jwt-proxy";

export { ArgoCdOidcCluster, argoCdWorkloadSubjects } from "./argocd/oidc-cluster";
export type { ArgoCdOidcClusterConfig } from "./argocd/oidc-cluster";
