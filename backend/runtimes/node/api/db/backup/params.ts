export type BackupVendor = "postgres" | "oracle" | "azure";

export type PostgresBackupParams = {
  connectionString?: string;
  poolMax?: number;
};

export type OracleBackupParams = {
  user?: string;
  tnsAlias?: string;
  walletPath?: string;
  password?: string;
  walletPassword?: string;
  poolMax?: number;
};

export type AzureBackupParams = {
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  port?: number;
  poolMax?: number;
};

export type BackupParams =
  | PostgresBackupParams
  | OracleBackupParams
  | AzureBackupParams;

export type MaskedPostgresBackupParams = {
  connectionString: string;
  poolMax: number;
};

export type MaskedOracleBackupParams = {
  user: string;
  tnsAlias: string;
  walletPath: string;
  poolMax: number;
  hasPassword: boolean;
  hasWalletPassword: boolean;
};

export type MaskedAzureBackupParams = {
  server: string;
  database: string;
  user: string;
  port: number;
  poolMax: number;
  hasPassword: boolean;
};

export type MaskedBackupParams =
  | MaskedPostgresBackupParams
  | MaskedOracleBackupParams
  | MaskedAzureBackupParams;
