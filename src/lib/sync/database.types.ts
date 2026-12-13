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
			music_catalog_artist_channels: {
				Row: {
					name_language: string | null;
					name_type: string | null;
					alternative_name_entries: Json | null;
					alternative_name_entries_override: Json | null;
					alternative_names: string[] | null;
					alternative_names_override: string[] | null;
					edited_at: string | null;
					artist_id: string | null;
					checked_at: string | null;
					name: string;
					verified_at: string | null;
					youtube_id: string;
				};
				Insert: {
					name_language?: string | null;
					name_type?: string | null;
					alternative_name_entries?: Json | null;
					alternative_name_entries_override?: Json | null;
					edited_at?: string | null;
					alternative_names?: string[] | null;
					alternative_names_override?: string[] | null;
					artist_id?: string | null;
					checked_at?: string | null;
					name: string;
					verified_at?: string | null;
					youtube_id: string;
				};
				Update: Partial<
					Database["public"]["Tables"]["music_catalog_artist_channels"]["Insert"]
				>;
				Relationships: [
					{
						foreignKeyName: "music_catalog_artist_channels_artist_id_fkey";
						columns: ["artist_id"];
						isOneToOne: false;
						referencedRelation: "music_catalog_artists";
						referencedColumns: ["id"];
					},
				];
			};
			music_catalog_artists: {
				Row: {
					name_language: string | null;
					name_type: string | null;
					alternative_name_entries: Json | null;
					edited_at: string | null;
					alternative_names: string[] | null;
					musicbrainz_aliases: Json | null;
					youtube_checked_at: string | null;
					youtube_check_version: number | null;
					id: string;
					musicbrainz_id: string | null;
					name: string;
					youtube_id: string | null;
				};
				Insert: {
					name_language?: string | null;
					name_type?: string | null;
					alternative_name_entries?: Json | null;
					edited_at?: string | null;
					alternative_names?: string[] | null;
					musicbrainz_aliases?: Json | null;
					youtube_checked_at?: string | null;
					youtube_check_version?: number | null;
					id?: string;
					musicbrainz_id?: string | null;
					name: string;
					youtube_id?: string | null;
				};
				Update: {
					name_language?: string | null;
					name_type?: string | null;
					alternative_name_entries?: Json | null;
					edited_at?: string | null;
					alternative_names?: string[] | null;
					musicbrainz_aliases?: Json | null;
					youtube_checked_at?: string | null;
					youtube_check_version?: number | null;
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
			music_catalog_song_credits: {
				Row: {
					artist_id: string | null;
					channel_id: string | null;
					credited_name: string;
					role: string | null;
					position: number;
					youtube_id: string;
				};
				Insert: {
					artist_id?: string | null;
					channel_id?: string | null;
					credited_name: string;
					role?: string | null;
					position: number;
					youtube_id: string;
				};
				Update: Partial<
					Database["public"]["Tables"]["music_catalog_song_credits"]["Insert"]
				>;
				Relationships: [
					{
						foreignKeyName: "music_catalog_song_credits_artist_id_fkey";
						columns: ["artist_id"];
						isOneToOne: false;
						referencedRelation: "music_catalog_artists";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "music_catalog_song_credits_youtube_id_fkey";
						columns: ["youtube_id"];
						isOneToOne: false;
						referencedRelation: "music_catalog_songs";
						referencedColumns: ["youtube_id"];
					},
				];
			};
			music_catalog_songs: {
				Row: {
					title_language: string | null;
					title_type: string | null;
					alternative_title_entries: Json | null;
					alternative_title_entries_override: Json | null;
					alternative_titles: string[] | null;
					alternative_titles_override: string[] | null;
					edited_at: string | null;
					artist_credit: string;
					artist_id: string | null;
					metadata_version: number | null;
					recording_checked_at: string | null;
					recording_mbid: string | null;
					recording_aliases: Json | null;
					recording_source: string | null;
					recording_status: string | null;
					title: string;
					title_metadata: Json | null;
					classification_override: Json | null;
					upload: boolean | null;
					verified_at: string | null;
					youtube_id: string;
				};
				Insert: {
					title_language?: string | null;
					title_type?: string | null;
					alternative_title_entries?: Json | null;
					alternative_title_entries_override?: Json | null;
					alternative_titles?: string[] | null;
					alternative_titles_override?: string[] | null;
					edited_at?: string | null;
					artist_credit: string;
					artist_id?: string | null;
					metadata_version?: number | null;
					recording_checked_at?: string | null;
					recording_mbid?: string | null;
					recording_aliases?: Json | null;
					recording_source?: string | null;
					recording_status?: string | null;
					title: string;
					title_metadata?: Json | null;
					classification_override?: Json | null;
					upload?: boolean | null;
					verified_at?: string | null;
					youtube_id: string;
				};
				Update: Partial<
					Database["public"]["Tables"]["music_catalog_songs"]["Insert"]
				>;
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
			catalog_admin_list: {
				Args: { p_section: string; p_query: string; p_offset: number };
				Returns: Json;
			};
			catalog_admin_list_artists: {
				Args: { p_query: string; p_offset: number };
				Returns: Json;
			};
			catalog_admin_update: {
				Args: { p_actor: string; p_action: string; p_data: Json };
				Returns: string;
			};
			catalog_is_trusted_user: {
				Args: { p_user_id: string };
				Returns: boolean;
			};
			catalog_submit_artist_correction: {
				Args: {
					p_actor: string;
					p_artist: string | null;
					p_channel: string | null;
					p_base: string | null;
					p_proposed: Json;
					p_admin: boolean;
				};
				Returns: Json;
			};
			catalog_submit_correction: {
				Args: {
					p_actor: string;
					p_video: string;
					p_base: string | null;
					p_proposed: Json;
					p_original_title: string | null;
					p_admin: boolean;
				};
				Returns: Json;
			};
			allow_music_catalog_submission: {
				Args:
					| { p_user_id: string }
					| { p_user_id: string; p_followup: boolean };
				Returns: boolean;
			};
			publish_client_catalog_artist: {
				Args: {
					p_youtube_id: string;
					p_name: string;
					p_musicbrainz_id: string | null;
					p_alternative_names: string[];
					p_musicbrainz_aliases?: Json;
					p_name_language?: string | null;
					p_name_type?: string | null;
					p_alternative_name_entries?: Json;
				};
				Returns: undefined;
			};
			publish_client_catalog_video: {
				Args: {
					p_youtube_id: string;
					p_base_verified_at: string | null;
					p_metadata: Json;
					p_artists: Json;
					p_channel_checks: Json;
					p_channel_check_version: number;
				};
				Returns: string;
			};
			claim_music_catalog_job: {
				Args: { p_key: string; p_kind: string };
				Returns: string | null;
			};
			delete_custom_wrapped: {
				Args: { wrapped_id: string };
				Returns: undefined;
			};
			publish_music_catalog_artist: {
				Args: {
					p_musicbrainz_id: string | null;
					p_name: string;
					p_youtube_id: string;
				};
				Returns: undefined;
			};
			publish_music_catalog_video: {
				Args: {
					p_highlight: Json;
					p_metadata: Json;
					p_trusted: boolean;
					p_youtube_id: string;
				};
				Returns: undefined;
			};
			publish_music_catalog_artist_names: {
				Args: {
					p_alternative_names: string[];
					p_match_checked: boolean;
					p_musicbrainz_id: string | null;
					p_name: string;
					p_youtube_id: string;
				};
				Returns: undefined;
			};
			save_music_catalog_musicbrainz_channel: {
				Args: {
					p_artist_mbid: string;
					p_youtube_id: string | null;
					p_name: string | null;
					p_alternative_names: string[];
					p_lookup_version?: number;
				};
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
			release_music_catalog_job: {
				Args: { p_key: string; p_kind: string; p_token: string };
				Returns: undefined;
			};
			reserve_music_catalog_provider_slot: {
				Args: Record<PropertyKey, never>;
				Returns: boolean;
			};
			withdraw_music_catalog_artist: {
				Args: { p_youtube_id: string };
				Returns: undefined;
			};
			withdraw_music_catalog_video: {
				Args: { p_youtube_id: string };
				Returns: undefined;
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
