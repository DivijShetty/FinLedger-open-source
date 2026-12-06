export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      accounts: {
        Row: {
          archived_at: string | null
          color: string | null
          created_at: string
          currency: string
          icon: string | null
          id: string
          institution: string | null
          is_liability: boolean | null
          is_liquid: boolean | null
          last4: string | null
          name: string
          opening_date: string
          type: Database["public"]["Enums"]["account_type"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          color?: string | null
          created_at?: string
          currency?: string
          icon?: string | null
          id?: string
          institution?: string | null
          is_liability?: never
          is_liquid?: never
          last4?: string | null
          name: string
          opening_date: string
          type: Database["public"]["Enums"]["account_type"]
          updated_at?: string
          user_id: string
        }
        Update: {
          archived_at?: string | null
          color?: string | null
          created_at?: string
          currency?: string
          icon?: string | null
          id?: string
          institution?: string | null
          is_liability?: never
          is_liquid?: never
          last4?: string | null
          name?: string
          opening_date?: string
          type?: Database["public"]["Enums"]["account_type"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      app_allowlist: {
        Row: {
          created_at: string
          email: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email: string
        }
        Update: {
          created_at?: string
          email?: string
        }
        Relationships: []
      }
      app_config: {
        Row: {
          id: string
          registration_mode: string
          singleton: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          registration_mode?: string
          singleton?: boolean
          updated_at?: string
        }
        Update: {
          id?: string
          registration_mode?: string
          singleton?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      app_memberships: {
        Row: {
          admitted_via: string
          created_at: string
          disabled_at: string | null
          id: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          admitted_via: string
          created_at?: string
          disabled_at?: string | null
          id?: string
          status?: string
          user_id: string
        }
        Update: {
          admitted_via?: string
          created_at?: string
          disabled_at?: string | null
          id?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          action: string
          after: Json | null
          before: Json | null
          created_at: string
          id: number
          row_id: string
          table_name: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          after?: Json | null
          before?: Json | null
          created_at?: string
          id?: never
          row_id: string
          table_name: string
          user_id: string
        }
        Update: {
          action?: string
          after?: Json | null
          before?: Json | null
          created_at?: string
          id?: never
          row_id?: string
          table_name?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      budgets: {
        Row: {
          amount_paise: number
          archived_at: string | null
          category_id: string | null
          created_at: string
          id: string
          name: string
          period_month: string
          scope: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount_paise: number
          archived_at?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          name: string
          period_month: string
          scope: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_paise?: number
          archived_at?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          name?: string
          period_month?: string
          scope?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "budgets_category_id_user_id_fkey"
            columns: ["category_id", "user_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "budgets_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      categories: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          is_living_expense: boolean
          kind: Database["public"]["Enums"]["category_kind"]
          name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_living_expense?: boolean
          kind: Database["public"]["Enums"]["category_kind"]
          name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          is_living_expense?: boolean
          kind?: Database["public"]["Enums"]["category_kind"]
          name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      goal_allocations: {
        Row: {
          allocated_on: string
          amount_paise: number
          created_at: string
          goal_id: string
          id: string
          note: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          allocated_on: string
          amount_paise: number
          created_at?: string
          goal_id: string
          id?: string
          note?: string | null
          user_id: string
        }
        Update: {
          allocated_on?: string
          amount_paise?: number
          created_at?: string
          goal_id?: string
          id?: string
          note?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "goal_allocations_goal_id_user_id_fkey"
            columns: ["goal_id", "user_id"]
            isOneToOne: false
            referencedRelation: "savings_goals"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "goal_allocations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      investment_operations: {
        Row: {
          amount_paise: number
          created_at: string
          id: string
          investment_id: string
          is_full_redemption: boolean
          kind: Database["public"]["Enums"]["investment_op_kind"]
          note: string | null
          occurred_at: string
          source: Database["public"]["Enums"]["txn_source"]
          status: string
          transaction_id: string
          units: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount_paise: number
          created_at?: string
          id?: string
          investment_id: string
          is_full_redemption?: boolean
          kind: Database["public"]["Enums"]["investment_op_kind"]
          note?: string | null
          occurred_at: string
          source?: Database["public"]["Enums"]["txn_source"]
          status?: string
          transaction_id: string
          units?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_paise?: number
          created_at?: string
          id?: string
          investment_id?: string
          is_full_redemption?: boolean
          kind?: Database["public"]["Enums"]["investment_op_kind"]
          note?: string | null
          occurred_at?: string
          source?: Database["public"]["Enums"]["txn_source"]
          status?: string
          transaction_id?: string
          units?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "investment_operations_investment_id_user_id_fkey"
            columns: ["investment_id", "user_id"]
            isOneToOne: false
            referencedRelation: "investments"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "investment_operations_transaction_id_user_id_fkey"
            columns: ["transaction_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "investment_operations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      investment_valuations: {
        Row: {
          as_of: string
          created_at: string
          id: string
          investment_id: string
          note: string | null
          updated_at: string
          user_id: string
          value_paise: number
        }
        ComputedFields: never
        Insert: {
          as_of: string
          created_at?: string
          id?: string
          investment_id: string
          note?: string | null
          updated_at?: string
          user_id: string
          value_paise: number
        }
        Update: {
          as_of?: string
          created_at?: string
          id?: string
          investment_id?: string
          note?: string | null
          updated_at?: string
          user_id?: string
          value_paise?: number
        }
        Relationships: [
          {
            foreignKeyName: "investment_valuations_investment_id_user_id_fkey"
            columns: ["investment_id", "user_id"]
            isOneToOne: false
            referencedRelation: "investments"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "investment_valuations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      investments: {
        Row: {
          account_id: string
          closed_on: string | null
          created_at: string
          id: string
          identifier: string | null
          institution: string | null
          kind: Database["public"]["Enums"]["investment_kind"]
          name: string
          note: string | null
          opened_on: string
          status: Database["public"]["Enums"]["investment_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          closed_on?: string | null
          created_at?: string
          id?: string
          identifier?: string | null
          institution?: string | null
          kind?: Database["public"]["Enums"]["investment_kind"]
          name: string
          note?: string | null
          opened_on: string
          status?: Database["public"]["Enums"]["investment_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          closed_on?: string | null
          created_at?: string
          id?: string
          identifier?: string | null
          institution?: string | null
          kind?: Database["public"]["Enums"]["investment_kind"]
          name?: string
          note?: string | null
          opened_on?: string
          status?: Database["public"]["Enums"]["investment_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "investments_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "investments_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "investments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      invites: {
        Row: {
          consumed_at: string | null
          consumed_by: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
        }
        ComputedFields: never
        Insert: {
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          email: string
          expires_at: string
          id?: string
        }
        Update: {
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
        }
        Relationships: []
      }
      ledger_requests: {
        Row: {
          created_at: string
          fingerprint: string
          kind: string
          request_id: string
          result_id: string | null
          target_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fingerprint: string
          kind: string
          request_id: string
          result_id?: string | null
          target_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          fingerprint?: string
          kind?: string
          request_id?: string
          result_id?: string | null
          target_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_repayments: {
        Row: {
          account_id: string
          amount_paise: number
          created_at: string
          fee_paise: number
          fee_txn_id: string | null
          id: string
          interest_paise: number
          interest_txn_id: string | null
          loan_id: string
          note: string | null
          paid_at: string
          principal_paise: number
          source: Database["public"]["Enums"]["txn_source"]
          status: Database["public"]["Enums"]["loan_repayment_state"]
          time_precision: string
          transaction_id: string | null
          unallocated_paise: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          amount_paise: number
          created_at?: string
          fee_paise?: number
          fee_txn_id?: string | null
          id?: string
          interest_paise?: number
          interest_txn_id?: string | null
          loan_id: string
          note?: string | null
          paid_at: string
          principal_paise?: number
          source?: Database["public"]["Enums"]["txn_source"]
          status?: Database["public"]["Enums"]["loan_repayment_state"]
          time_precision?: string
          transaction_id?: string | null
          unallocated_paise?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          amount_paise?: number
          created_at?: string
          fee_paise?: number
          fee_txn_id?: string | null
          id?: string
          interest_paise?: number
          interest_txn_id?: string | null
          loan_id?: string
          note?: string | null
          paid_at?: string
          principal_paise?: number
          source?: Database["public"]["Enums"]["txn_source"]
          status?: Database["public"]["Enums"]["loan_repayment_state"]
          time_precision?: string
          transaction_id?: string | null
          unallocated_paise?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loan_repayments_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_fee_txn_id_user_id_fkey"
            columns: ["fee_txn_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_interest_txn_id_user_id_fkey"
            columns: ["interest_txn_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_loan_id_user_id_fkey"
            columns: ["loan_id", "user_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_transaction_id_user_id_fkey"
            columns: ["transaction_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loan_repayments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      loans: {
        Row: {
          account_id: string
          annual_interest_rate: number | null
          closed_on: string | null
          created_at: string
          disbursed_paise: number | null
          emi_frequency:
            | Database["public"]["Enums"]["recurrence_frequency"]
            | null
          emi_paise: number | null
          id: string
          kind: Database["public"]["Enums"]["loan_kind"]
          lender: string | null
          lender_outstanding_paise: number | null
          lender_verified_on: string | null
          maturity_date: string | null
          name: string
          next_installment_date: string | null
          note: string | null
          opening_date: string
          prepayment_charges: string | null
          rate_type: Database["public"]["Enums"]["loan_rate_type"] | null
          repayment_start_date: string | null
          sanctioned_paise: number | null
          scheme: string | null
          status: Database["public"]["Enums"]["loan_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          annual_interest_rate?: number | null
          closed_on?: string | null
          created_at?: string
          disbursed_paise?: number | null
          emi_frequency?:
            | Database["public"]["Enums"]["recurrence_frequency"]
            | null
          emi_paise?: number | null
          id?: string
          kind?: Database["public"]["Enums"]["loan_kind"]
          lender?: string | null
          lender_outstanding_paise?: number | null
          lender_verified_on?: string | null
          maturity_date?: string | null
          name: string
          next_installment_date?: string | null
          note?: string | null
          opening_date: string
          prepayment_charges?: string | null
          rate_type?: Database["public"]["Enums"]["loan_rate_type"] | null
          repayment_start_date?: string | null
          sanctioned_paise?: number | null
          scheme?: string | null
          status?: Database["public"]["Enums"]["loan_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          annual_interest_rate?: number | null
          closed_on?: string | null
          created_at?: string
          disbursed_paise?: number | null
          emi_frequency?:
            | Database["public"]["Enums"]["recurrence_frequency"]
            | null
          emi_paise?: number | null
          id?: string
          kind?: Database["public"]["Enums"]["loan_kind"]
          lender?: string | null
          lender_outstanding_paise?: number | null
          lender_verified_on?: string | null
          maturity_date?: string | null
          name?: string
          next_installment_date?: string | null
          note?: string | null
          opening_date?: string
          prepayment_charges?: string | null
          rate_type?: Database["public"]["Enums"]["loan_rate_type"] | null
          repayment_start_date?: string | null
          sanctioned_paise?: number | null
          scheme?: string | null
          status?: Database["public"]["Enums"]["loan_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loans_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "loans_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "loans_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string | null
          email: string | null
          id: string
          onboarding_completed_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
          onboarding_completed_at?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
          onboarding_completed_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      recurrence_occurrences: {
        Row: {
          amount_paise: number | null
          created_at: string
          due_at: string
          id: string
          last_error: string | null
          local_date: string
          posted_at: string | null
          postponed_to: string | null
          rule_id: string
          skipped_at: string | null
          status: Database["public"]["Enums"]["occurrence_status"]
          transaction_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount_paise?: number | null
          created_at?: string
          due_at: string
          id?: string
          last_error?: string | null
          local_date: string
          posted_at?: string | null
          postponed_to?: string | null
          rule_id: string
          skipped_at?: string | null
          status?: Database["public"]["Enums"]["occurrence_status"]
          transaction_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_paise?: number | null
          created_at?: string
          due_at?: string
          id?: string
          last_error?: string | null
          local_date?: string
          posted_at?: string | null
          postponed_to?: string | null
          rule_id?: string
          skipped_at?: string | null
          status?: Database["public"]["Enums"]["occurrence_status"]
          transaction_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurrence_occurrences_rule_id_user_id_fkey"
            columns: ["rule_id", "user_id"]
            isOneToOne: false
            referencedRelation: "recurrence_rules"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_occurrences_transaction_id_user_id_fkey"
            columns: ["transaction_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      recurrence_rules: {
        Row: {
          account_id: string
          amount_paise: number | null
          anchor_day: number | null
          auto_post: boolean
          category_id: string
          created_at: string
          description: string | null
          end_date: string | null
          ended_at: string | null
          frequency: Database["public"]["Enums"]["recurrence_frequency"]
          generate_from: string | null
          id: string
          interval_count: number
          investment_id: string | null
          is_variable: boolean
          loan_id: string | null
          local_time: string
          merchant: string | null
          paused_at: string | null
          payment_method: string | null
          request_id: string | null
          start_date: string
          status: Database["public"]["Enums"]["recurrence_status"]
          timezone: string
          type: Database["public"]["Enums"]["txn_type"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          amount_paise?: number | null
          anchor_day?: number | null
          auto_post?: boolean
          category_id: string
          created_at?: string
          description?: string | null
          end_date?: string | null
          ended_at?: string | null
          frequency: Database["public"]["Enums"]["recurrence_frequency"]
          generate_from?: string | null
          id?: string
          interval_count?: number
          investment_id?: string | null
          is_variable?: boolean
          loan_id?: string | null
          local_time?: string
          merchant?: string | null
          paused_at?: string | null
          payment_method?: string | null
          request_id?: string | null
          start_date: string
          status?: Database["public"]["Enums"]["recurrence_status"]
          timezone: string
          type: Database["public"]["Enums"]["txn_type"]
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          amount_paise?: number | null
          anchor_day?: number | null
          auto_post?: boolean
          category_id?: string
          created_at?: string
          description?: string | null
          end_date?: string | null
          ended_at?: string | null
          frequency?: Database["public"]["Enums"]["recurrence_frequency"]
          generate_from?: string | null
          id?: string
          interval_count?: number
          investment_id?: string | null
          is_variable?: boolean
          loan_id?: string | null
          local_time?: string
          merchant?: string | null
          paused_at?: string | null
          payment_method?: string | null
          request_id?: string | null
          start_date?: string
          status?: Database["public"]["Enums"]["recurrence_status"]
          timezone?: string
          type?: Database["public"]["Enums"]["txn_type"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurrence_rules_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_rules_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_rules_category_id_user_id_fkey"
            columns: ["category_id", "user_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_rules_investment_fkey"
            columns: ["investment_id", "user_id"]
            isOneToOne: false
            referencedRelation: "investments"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_rules_loan_fkey"
            columns: ["loan_id", "user_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_rules_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      savings_goals: {
        Row: {
          category: Database["public"]["Enums"]["goal_category"]
          created_at: string
          id: string
          linked_account_id: string | null
          linked_investment_id: string | null
          name: string
          note: string | null
          planned_monthly_paise: number | null
          status: Database["public"]["Enums"]["goal_status"]
          target_date: string | null
          target_paise: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category?: Database["public"]["Enums"]["goal_category"]
          created_at?: string
          id?: string
          linked_account_id?: string | null
          linked_investment_id?: string | null
          name: string
          note?: string | null
          planned_monthly_paise?: number | null
          status?: Database["public"]["Enums"]["goal_status"]
          target_date?: string | null
          target_paise: number
          updated_at?: string
          user_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["goal_category"]
          created_at?: string
          id?: string
          linked_account_id?: string | null
          linked_investment_id?: string | null
          name?: string
          note?: string | null
          planned_monthly_paise?: number | null
          status?: Database["public"]["Enums"]["goal_status"]
          target_date?: string | null
          target_paise?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "savings_goals_linked_account_id_user_id_fkey"
            columns: ["linked_account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "savings_goals_linked_account_id_user_id_fkey"
            columns: ["linked_account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "savings_goals_linked_investment_id_user_id_fkey"
            columns: ["linked_investment_id", "user_id"]
            isOneToOne: false
            referencedRelation: "investments"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "savings_goals_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_entries: {
        Row: {
          account_id: string
          amount_paise: number
          created_at: string
          id: string
          transaction_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          amount_paise: number
          created_at?: string
          id?: string
          transaction_id: string
          user_id: string
        }
        Update: {
          account_id?: string
          amount_paise?: number
          created_at?: string
          id?: string
          transaction_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_entries_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "transaction_entries_account_id_user_id_fkey"
            columns: ["account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "transaction_entries_transaction_id_user_id_fkey"
            columns: ["transaction_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      transactions: {
        Row: {
          category_id: string | null
          client_request_id: string | null
          created_at: string
          description: string | null
          id: string
          merchant: string | null
          occurred_at: string
          payment_method: string | null
          refund_of_id: string | null
          source: Database["public"]["Enums"]["txn_source"]
          status: Database["public"]["Enums"]["txn_status"]
          tags: string[]
          time_precision: string
          type: Database["public"]["Enums"]["txn_type"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category_id?: string | null
          client_request_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          merchant?: string | null
          occurred_at: string
          payment_method?: string | null
          refund_of_id?: string | null
          source?: Database["public"]["Enums"]["txn_source"]
          status?: Database["public"]["Enums"]["txn_status"]
          tags?: string[]
          time_precision?: string
          type: Database["public"]["Enums"]["txn_type"]
          updated_at?: string
          user_id: string
        }
        Update: {
          category_id?: string | null
          client_request_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          merchant?: string | null
          occurred_at?: string
          payment_method?: string | null
          refund_of_id?: string | null
          source?: Database["public"]["Enums"]["txn_source"]
          status?: Database["public"]["Enums"]["txn_status"]
          tags?: string[]
          time_precision?: string
          type?: Database["public"]["Enums"]["txn_type"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transactions_category_id_user_id_fkey"
            columns: ["category_id", "user_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "transactions_refund_of_id_user_id_fkey"
            columns: ["refund_of_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "transactions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_preferences: {
        Row: {
          created_at: string
          currency: string
          date_format: string
          default_account_id: string | null
          theme: string
          time_format: string
          timezone: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency?: string
          date_format?: string
          default_account_id?: string | null
          theme?: string
          time_format?: string
          timezone?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          currency?: string
          date_format?: string
          default_account_id?: string | null
          theme?: string
          time_format?: string
          timezone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_preferences_default_account_id_user_id_fkey"
            columns: ["default_account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["account_id", "user_id"]
          },
          {
            foreignKeyName: "user_preferences_default_account_id_user_id_fkey"
            columns: ["default_account_id", "user_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "user_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      account_balances: {
        Row: {
          account_id: string | null
          archived_at: string | null
          balance_paise: number | null
          is_liability: boolean | null
          is_liquid: boolean | null
          name: string | null
          type: Database["public"]["Enums"]["account_type"] | null
          user_id: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      recurring_upcoming: {
        Row: {
          account_archived_at: string | null
          account_id: string | null
          account_name: string | null
          amount_paise: number | null
          anchor_day: number | null
          auto_post: boolean | null
          category_id: string | null
          category_name: string | null
          description: string | null
          due_at: string | null
          end_date: string | null
          frequency: Database["public"]["Enums"]["recurrence_frequency"] | null
          interval_count: number | null
          investment_account_id: string | null
          investment_id: string | null
          investment_name: string | null
          is_variable: boolean | null
          last_error: string | null
          loan_account_id: string | null
          loan_id: string | null
          loan_name: string | null
          local_date: string | null
          local_time: string | null
          merchant: string | null
          occurrence_id: string | null
          payment_method: string | null
          posted_at: string | null
          postponed_to: string | null
          rule_amount_paise: number | null
          rule_id: string | null
          rule_status: Database["public"]["Enums"]["recurrence_status"] | null
          scheduled_date: string | null
          start_date: string | null
          status: Database["public"]["Enums"]["occurrence_status"] | null
          timezone: string | null
          transaction_id: string | null
          type: Database["public"]["Enums"]["txn_type"] | null
          user_id: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "recurrence_occurrences_rule_id_user_id_fkey"
            columns: ["rule_id", "user_id"]
            isOneToOne: false
            referencedRelation: "recurrence_rules"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "recurrence_occurrences_transaction_id_user_id_fkey"
            columns: ["transaction_id", "user_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
    }
    Functions: {
      access_state: { Args: Record<PropertyKey, never>; Returns: string }
      allocate_loan_repayment: {
        Args: {
          p_expense_category_id?: string
          p_fee_paise: number
          p_interest_paise: number
          p_note?: string
          p_principal_paise: number
          p_repayment_id: string
          p_request_id: string
        }
        Returns: string
      }
      complete_onboarding: {
        Args: { p_accounts: Json; p_display_name: string }
        Returns: undefined
      }
      confirm_occurrence: {
        Args: {
          p_amount_paise?: number
          p_category_id?: string
          p_description?: string
          p_merchant?: string
          p_occurred_at?: string
          p_occurrence_id: string
          p_payment_method?: string
          p_request_id: string
        }
        Returns: string
      }
      create_account: {
        Args: {
          p_color?: string
          p_icon?: string
          p_institution?: string
          p_last4?: string
          p_name: string
          p_opening_balance_paise?: number
          p_opening_date: string
          p_request_id: string
          p_type: Database["public"]["Enums"]["account_type"]
        }
        Returns: string
      }
      create_investment: {
        Args: {
          p_account_id?: string
          p_account_name?: string
          p_identifier?: string
          p_institution?: string
          p_kind?: Database["public"]["Enums"]["investment_kind"]
          p_name: string
          p_note?: string
          p_opened_on?: string
          p_request_id: string
          p_value_paise?: number
          p_valued_on?: string
        }
        Returns: string
      }
      create_investment_sip_rule: {
        Args: {
          p_amount_paise: number
          p_auto_post?: boolean
          p_category_id?: string
          p_frequency: Database["public"]["Enums"]["recurrence_frequency"]
          p_investment_id: string
          p_request_id: string
          p_source_account_id: string
          p_start_date: string
        }
        Returns: string
      }
      create_loan: {
        Args: {
          p_account_id?: string
          p_account_name?: string
          p_annual_interest_rate?: number
          p_disbursed_paise?: number
          p_emi_frequency?: Database["public"]["Enums"]["recurrence_frequency"]
          p_emi_paise?: number
          p_kind?: Database["public"]["Enums"]["loan_kind"]
          p_lender?: string
          p_lender_outstanding_paise?: number
          p_lender_verified_on?: string
          p_maturity_date?: string
          p_name: string
          p_next_installment_date?: string
          p_note?: string
          p_opening_date?: string
          p_prepayment_charges?: string
          p_rate_type?: Database["public"]["Enums"]["loan_rate_type"]
          p_repayment_start_date?: string
          p_request_id: string
          p_sanctioned_paise?: number
          p_scheme?: string
        }
        Returns: string
      }
      create_loan_emi_rule: {
        Args: {
          p_amount_paise: number
          p_auto_post?: boolean
          p_category_id?: string
          p_frequency: Database["public"]["Enums"]["recurrence_frequency"]
          p_loan_id: string
          p_request_id: string
          p_source_account_id: string
          p_start_date: string
        }
        Returns: string
      }
      create_recurring_rule_from_transaction: {
        Args: {
          p_auto_post?: boolean
          p_end_date?: string
          p_frequency: Database["public"]["Enums"]["recurrence_frequency"]
          p_interval_count?: number
          p_request_id: string
          p_transaction_id: string
        }
        Returns: string
      }
      delete_my_account: {
        Args: { p_email: string; p_phrase: string }
        Returns: undefined
      }
      earmarkable_paise: { Args: Record<PropertyKey, never>; Returns: number }
      ensure_profile: { Args: Record<PropertyKey, never>; Returns: boolean }
      post_transaction: {
        Args: {
          p_category_id?: string
          p_description?: string
          p_entries: Json
          p_merchant?: string
          p_occurred_at: string
          p_payment_method?: string
          p_refund_of_id?: string
          p_request_id: string
          p_source?: Database["public"]["Enums"]["txn_source"]
          p_tags?: string[]
          p_time_precision?: string
          p_type: Database["public"]["Enums"]["txn_type"]
        }
        Returns: string
      }
      postpone_occurrence: {
        Args: { p_occurrence_id: string; p_to: string }
        Returns: string
      }
      record_investment_operation: {
        Args: {
          p_amount_paise: number
          p_counter_account_id: string
          p_full_redemption?: boolean
          p_investment_id: string
          p_kind: Database["public"]["Enums"]["investment_op_kind"]
          p_note?: string
          p_occurred_at?: string
          p_request_id: string
          p_units?: number
        }
        Returns: string
      }
      record_loan_repayment: {
        Args: {
          p_amount_paise: number
          p_loan_id: string
          p_note?: string
          p_occurred_at: string
          p_request_id: string
          p_source_account_id: string
        }
        Returns: string
      }
      recurrence_sync: { Args: Record<PropertyKey, never>; Returns: number }
      set_recurrence_status: {
        Args: {
          p_rule_id: string
          p_status: Database["public"]["Enums"]["recurrence_status"]
        }
        Returns: undefined
      }
      skip_occurrence: { Args: { p_occurrence_id: string }; Returns: string }
      update_investment_operation_units: {
        Args: { p_operation_id: string; p_request_id: string; p_units: number }
        Returns: string
      }
      update_transaction: {
        Args: {
          p_category_id?: string
          p_description?: string
          p_entries: Json
          p_id: string
          p_merchant?: string
          p_occurred_at: string
          p_payment_method?: string
          p_request_id: string
          p_tags?: string[]
          p_time_precision?: string
        }
        Returns: string
      }
      void_investment_operation: {
        Args: { p_operation_id: string; p_request_id: string }
        Returns: string
      }
      void_transaction: {
        Args: { p_id: string; p_request_id: string }
        Returns: string
      }
    }
    Enums: {
      account_type:
        | "bank_savings"
        | "bank_current"
        | "cash"
        | "wallet"
        | "credit_card"
        | "fixed_deposit"
        | "loan"
        | "investment"
        | "other"
      category_kind: "income" | "expense"
      goal_category:
        | "emergency_fund"
        | "education"
        | "loan_repayment"
        | "purchase"
        | "long_term"
        | "other"
      goal_status: "active" | "paused" | "completed" | "archived"
      investment_kind: "mutual_fund" | "stock_etf" | "fd_rd" | "other"
      investment_op_kind: "contribution" | "withdrawal"
      investment_status: "active" | "closed" | "archived"
      loan_kind: "education" | "personal" | "vehicle" | "other"
      loan_rate_type: "fixed" | "floating"
      loan_repayment_state: "unallocated" | "allocated"
      loan_status: "active" | "moratorium" | "repayment" | "closed"
      occurrence_status: "upcoming" | "posted" | "skipped"
      recurrence_frequency:
        | "daily"
        | "weekly"
        | "monthly"
        | "quarterly"
        | "yearly"
      recurrence_status: "active" | "paused" | "ended"
      txn_source: "manual" | "onboarding" | "recurring"
      txn_status: "posted" | "void"
      txn_type:
        | "expense"
        | "income"
        | "transfer"
        | "refund"
        | "adjustment"
        | "opening_balance"
        | "loan_repayment"
        | "investment_contribution"
        | "investment_withdrawal"
        | "loan_payment_pending"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      account_type: [
        "bank_savings",
        "bank_current",
        "cash",
        "wallet",
        "credit_card",
        "fixed_deposit",
        "loan",
        "investment",
        "other",
      ],
      category_kind: ["income", "expense"],
      goal_category: [
        "emergency_fund",
        "education",
        "loan_repayment",
        "purchase",
        "long_term",
        "other",
      ],
      goal_status: ["active", "paused", "completed", "archived"],
      investment_kind: ["mutual_fund", "stock_etf", "fd_rd", "other"],
      investment_op_kind: ["contribution", "withdrawal"],
      investment_status: ["active", "closed", "archived"],
      loan_kind: ["education", "personal", "vehicle", "other"],
      loan_rate_type: ["fixed", "floating"],
      loan_repayment_state: ["unallocated", "allocated"],
      loan_status: ["active", "moratorium", "repayment", "closed"],
      occurrence_status: ["upcoming", "posted", "skipped"],
      recurrence_frequency: [
        "daily",
        "weekly",
        "monthly",
        "quarterly",
        "yearly",
      ],
      recurrence_status: ["active", "paused", "ended"],
      txn_source: ["manual", "onboarding", "recurring"],
      txn_status: ["posted", "void"],
      txn_type: [
        "expense",
        "income",
        "transfer",
        "refund",
        "adjustment",
        "opening_balance",
        "loan_repayment",
        "investment_contribution",
        "investment_withdrawal",
        "loan_payment_pending",
      ],
    },
  },
} as const
