export type Json =
	| string
	| number
	| boolean
	| null
	| { [key: string]: Json | undefined }
	| Json[];

export type Database = {
	// Allows to automatically instantiate createClient with right options
	// instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
	__InternalSupabase: {
		PostgrestVersion: "14.18";
	};
	public: {
		Tables: {
			music_catalog_artists: {
				Row: {
					id: string;
					musicbrainz_id: string | null;
					name: string;
					youtube_id: string | null;
				};
				Insert: {
					id?: string;
					musicbrainz_id?: string | null;
					name: string;
					youtube_id?: string | null;
				};
				Update: {
					musicbrainz_id?: string | null;
					youtube_id?: string | null;
				};
				Relationships: [];
			};
			music_catalog_highlights: {
				Row: {
					analyzer: string;
					duration_ms: number;
					end_ms: number;
					label: string;
					start_ms: number;
					youtube_id: string;
				};
				Insert: Database["public"]["Tables"]["music_catalog_highlights"]["Row"];
				Update: never;
				Relationships: [
					{
						foreignKeyName: "music_catalog_highlights_youtube_id_fkey";
						columns: ["youtube_id"];
						isOneToOne: false;
						referencedRelation: "music_catalog_songs";
						referencedColumns: ["youtube_id"];
					},
				];
			};
			music_catalog_songs: {
				Row: {
					artist_credit: string;
					artist_id: string | null;
					recording_mbid: string | null;
					title: string;
					youtube_id: string;
				};
				Insert: {
					artist_credit: string;
					artist_id?: string | null;
					recording_mbid?: string | null;
					title: string;
					youtube_id: string;
				};
				Update: {
					artist_id?: string | null;
					recording_mbid?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: "music_catalog_songs_artist_id_fkey";
						columns: ["artist_id"];
						isOneToOne: false;
						referencedRelation: "music_catalog_artists";
						referencedColumns: ["id"];
					},
				];
			};
			playback_devices: {
				Row: {
					connection_token: string;
					id: string;
					kind: string;
					last_seen: string;
					name: string;
					peer_id: string;
					state: Json;
					user_id: string;
				};
				Insert: {
					connection_token: string;
					id: string;
					kind: string;
					last_seen?: string;
					name: string;
					peer_id: string;
					state: Json;
					user_id: string;
				};
				Update: {
					connection_token?: string;
					id?: string;
					kind?: string;
					last_seen?: string;
					name?: string;
					peer_id?: string;
					state?: Json;
					user_id?: string;
				};
				Relationships: [];
			};
			room_devices: {
				Row: {
					created_at: string;
					fingerprint: string;
					user_id: string;
				};
				Insert: {
					created_at?: string;
					fingerprint: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					fingerprint?: string;
					user_id?: string;
				};
				Relationships: [];
			};
			sync_records: {
				Row: {
					edit_id: string;
					key: string;
					modified_at: number;
					revision: number;
					updated_at: string;
					user_id: string;
					value: Json;
				};
				Insert: {
					edit_id?: string;
					key: string;
					modified_at?: number;
					revision?: number;
					updated_at?: string;
					user_id: string;
					value?: Json;
				};
				Update: {
					edit_id?: string;
					key?: string;
					modified_at?: number;
					revision?: number;
					updated_at?: string;
					user_id?: string;
					value?: Json;
				};
				Relationships: [];
			};
			wrapped_reports: {
				Row: {
					created_at: string;
					deleted: boolean;
					end_day: string;
					id: string;
					listen_count: number;
					report: Json;
					start_day: string | null;
					user_id: string;
					username: string;
				};
				Insert: {
					created_at: string;
					deleted?: never;
					end_day: string;
					id: string;
					listen_count: number;
					report: Json;
					start_day?: string | null;
					user_id: string;
					username: string;
				};
				Update: {
					created_at?: string;
					deleted?: never;
					end_day?: string;
					id?: string;
					listen_count?: number;
					report?: Json;
					start_day?: string | null;
					user_id?: string;
					username?: string;
				};
				Relationships: [];
			};
		};
		Views: {
			[_ in never]: never;
		};
		Functions: {
			delete_custom_wrapped: {
				Args: { wrapped_id: string };
				Returns: undefined;
			};
			publish_playback_device: {
				Args: {
					device_id: string;
					device_kind: string;
					device_name: string;
					device_peer: string;
					device_state: Json;
					device_token: string;
				};
				Returns: {
					connection_token: string;
					id: string;
					kind: string;
					last_seen: string;
					name: string;
					peer_id: string;
					state: Json;
					user_id: string;
				}[];
				SetofOptions: {
					from: "*";
					to: "playback_devices";
					isOneToOne: false;
					isSetofReturn: true;
				};
			};
			write_sync_record: {
				Args: {
					expected_revision: number;
					record_edit_id?: string;
					record_key: string;
					record_modified_at?: number;
					record_value: Json;
				};
				Returns: {
					edit_id: string;
					key: string;
					modified_at: number;
					revision: number;
					updated_at: string;
					user_id: string;
					value: Json;
				}[];
				SetofOptions: {
					from: "*";
					to: "sync_records";
					isOneToOne: false;
					isSetofReturn: true;
				};
			};
		};
		Enums: {
			[_ in never]: never;
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<
	keyof Database,
	"public"
>];

export type Tables<
	DefaultSchemaTableNameOrOptions extends
		| keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
				DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
		: never = never,
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
			DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
			Row: infer R;
		}
		? R
		: never
	: DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
				DefaultSchema["Views"])
		? (DefaultSchema["Tables"] &
				DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
				Row: infer R;
			}
			? R
			: never
		: never;

export type TablesInsert<
	DefaultSchemaTableNameOrOptions extends
		| keyof DefaultSchema["Tables"]
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
		: never = never,
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
			Insert: infer I;
		}
		? I
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
		? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
				Insert: infer I;
			}
			? I
			: never
		: never;

export type TablesUpdate<
	DefaultSchemaTableNameOrOptions extends
		| keyof DefaultSchema["Tables"]
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
		: never = never,
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
			Update: infer U;
		}
		? U
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
		? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
				Update: infer U;
			}
			? U
			: never
		: never;

export type Enums<
	DefaultSchemaEnumNameOrOptions extends
		| keyof DefaultSchema["Enums"]
		| { schema: keyof DatabaseWithoutInternals },
	EnumName extends DefaultSchemaEnumNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
		: never = never,
> = DefaultSchemaEnumNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
	: DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
		? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
		: never;

export type CompositeTypes<
	PublicCompositeTypeNameOrOptions extends
		| keyof DefaultSchema["CompositeTypes"]
		| { schema: keyof DatabaseWithoutInternals },
	CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
		: never = never,
> = PublicCompositeTypeNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
	: PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
		? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
		: never;

export const Constants = {
	public: {
		Enums: {},
	},
} as const;
