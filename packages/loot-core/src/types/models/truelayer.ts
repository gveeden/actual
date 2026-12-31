export type SyncServerTrueLayerAccount = {
  account_id: string;
  name: string;
  official_name: string;
  mask: string;
  institution: {
    id: string;
    name: string;
  };
  balance?: number;
};
