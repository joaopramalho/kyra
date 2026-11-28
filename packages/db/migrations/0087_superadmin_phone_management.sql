-- Admin-only assignment of Twilio numbers already present in provider inventory.
-- This changes the database-backed SIP tenant mapping; it never calls Twilio.
CREATE OR REPLACE FUNCTION app.superadmin_phone_numbers(p_tenant_id uuid)
RETURNS TABLE (
  id uuid, business_id uuid, e164 varchar, provider_phone_id varchar,
  voice_enabled boolean, sms_enabled boolean, status varchar,
  voice_webhook_status varchar, reclaim_scheduled_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_tenant_id) THEN
    RAISE no_data_found USING MESSAGE = 'Client not found.';
  END IF;
  RETURN QUERY
    SELECT p.id,p.business_id,p.e164,p.provider_phone_id,p.voice_enabled,p.sms_enabled,p.status,p.voice_webhook_status,p.reclaim_scheduled_at
    FROM public.phone_numbers p
    WHERE p.business_id = p_tenant_id OR p.status = 'unassigned'
    ORDER BY (p.business_id = p_tenant_id) DESC,p.e164;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_phone_numbers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_phone_numbers(uuid) TO lobbystack_app;

CREATE OR REPLACE FUNCTION app.superadmin_assign_phone_number(
  p_tenant_id uuid, p_e164 text, p_provider_sid text,
  p_voice_enabled boolean, p_sms_enabled boolean,
  p_replace boolean, p_request_id uuid
) RETURNS TABLE (id uuid, business_id uuid, e164 varchar, provider_phone_id varchar,
  voice_enabled boolean, sms_enabled boolean, status varchar)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
DECLARE
  existing public.phone_numbers%ROWTYPE;
  old_numbers jsonb;
  new_number public.phone_numbers%ROWTYPE;
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  IF p_e164 !~ '^[+][1-9][0-9]{7,14}$' OR p_provider_sid !~ '^PN[0-9a-fA-F]{32}$' THEN
    RAISE invalid_parameter_value USING MESSAGE = 'A valid E.164 number and Twilio phone SID are required.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_tenant_id) THEN
    RAISE no_data_found USING MESSAGE = 'Client not found.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('superadmin-phone:' || p_e164, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('superadmin-sid:' || p_provider_sid, 0));
  IF EXISTS (SELECT 1 FROM public.phone_numbers p WHERE p.provider_phone_id = p_provider_sid AND p.e164 <> p_e164) THEN
    RAISE unique_violation USING MESSAGE = 'The Twilio SID is already recorded for a different number.';
  END IF;
  SELECT p.* INTO existing FROM public.phone_numbers p WHERE p.e164 = p_e164 FOR UPDATE;
  IF NOT FOUND THEN
    SELECT p.* INTO existing FROM public.phone_numbers p WHERE p.provider_phone_id = p_provider_sid FOR UPDATE;
  END IF;
  IF existing.id IS NOT NULL AND existing.provider_phone_id IS NOT NULL AND existing.provider_phone_id <> p_provider_sid THEN
    RAISE unique_violation USING MESSAGE = 'The E.164 number is already associated with a different Twilio SID.';
  END IF;
  IF existing.id IS NOT NULL AND existing.status <> 'unassigned' AND existing.business_id <> p_tenant_id THEN
    RAISE unique_violation USING MESSAGE = 'This number is assigned to another tenant.';
  END IF;
  IF existing.id IS NOT NULL AND existing.business_id = p_tenant_id AND existing.status = 'active'
    AND EXISTS (SELECT 1 FROM public.phone_numbers p WHERE p.business_id=p_tenant_id AND p.status='active' AND p.id<>existing.id)
    AND NOT p_replace THEN
    RAISE unique_violation USING MESSAGE = 'This tenant already has an active phone number. Confirm replacement to continue.';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'e164',p.e164,'status',p.status)), '[]'::jsonb)
    INTO old_numbers FROM public.phone_numbers p
    WHERE p.business_id=p_tenant_id AND p.status='active' AND (existing.id IS NULL OR p.id<>existing.id);
  IF jsonb_array_length(old_numbers)>0 AND NOT p_replace THEN
    RAISE unique_violation USING MESSAGE = 'This tenant already has an active phone number. Confirm replacement to continue.';
  END IF;
  UPDATE public.phone_numbers p SET status='unassigned',voice_enabled=false,sms_enabled=false,updated_at=now()
    WHERE p.business_id=p_tenant_id AND p.status='active' AND (existing.id IS NULL OR p.id<>existing.id);

  IF existing.id IS NULL THEN
    INSERT INTO public.phone_numbers(business_id,e164,provider_phone_id,status,voice_enabled,sms_enabled,voice_webhook_status,updated_at)
      VALUES(p_tenant_id,p_e164,p_provider_sid,'active',p_voice_enabled,p_sms_enabled,'unknown',now())
      RETURNING * INTO new_number;
  ELSE
    UPDATE public.phone_numbers p SET business_id=p_tenant_id,e164=p_e164,provider_phone_id=p_provider_sid,
      status='active',voice_enabled=p_voice_enabled,sms_enabled=p_sms_enabled,reclaim_scheduled_at=NULL,reclaim_reason=NULL,updated_at=now()
      WHERE p.id=existing.id RETURNING * INTO new_number;
  END IF;

  INSERT INTO public.platform_admin_audit_events(actor_user_id,action,target_type,target_id,changes,request_id)
    VALUES(app.current_user_id(),CASE WHEN existing.id IS NOT NULL AND existing.business_id=p_tenant_id AND existing.status='active' THEN 'client.phone.configure' ELSE 'client.phone.assign' END,'business',p_tenant_id::text,
      jsonb_build_object('numberId',new_number.id,'e164',p_e164,'providerSid',p_provider_sid,
        'voiceEnabled',p_voice_enabled,'smsEnabled',p_sms_enabled,
        'previousVoiceEnabled',existing.voice_enabled,'previousSmsEnabled',existing.sms_enabled,'replaced',old_numbers),p_request_id);
  RETURN QUERY SELECT new_number.id,new_number.business_id,new_number.e164,new_number.provider_phone_id,
    new_number.voice_enabled,new_number.sms_enabled,new_number.status;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_assign_phone_number(uuid,text,text,boolean,boolean,boolean,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_assign_phone_number(uuid,text,text,boolean,boolean,boolean,uuid) TO lobbystack_app;

CREATE OR REPLACE FUNCTION app.superadmin_unassign_phone_number(p_tenant_id uuid,p_phone_number_id uuid,p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
DECLARE old_number public.phone_numbers%ROWTYPE;
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  SELECT p.* INTO old_number FROM public.phone_numbers p WHERE p.id=p_phone_number_id AND p.business_id=p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found USING MESSAGE = 'Assigned phone number not found.'; END IF;
  IF old_number.status <> 'unassigned' THEN
    UPDATE public.phone_numbers SET status='unassigned',voice_enabled=false,sms_enabled=false,updated_at=now() WHERE id=p_phone_number_id;
    INSERT INTO public.platform_admin_audit_events(actor_user_id,action,target_type,target_id,changes,request_id)
      VALUES(app.current_user_id(),'client.phone.unassign','business',p_tenant_id::text,
        jsonb_build_object('numberId',old_number.id,'e164',old_number.e164,'providerSid',old_number.provider_phone_id),p_request_id);
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_unassign_phone_number(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_unassign_phone_number(uuid,uuid,uuid) TO lobbystack_app;
