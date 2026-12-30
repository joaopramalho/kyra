-- With one platform texting number, an inbound text no longer names its tenant.
-- Returns every tenant holding this phone as a contact (so STOP reaches all of
-- them), the one that texted it last first. last_sent_at is null when a tenant
-- never texted it.
CREATE OR REPLACE FUNCTION app.resolve_businesses_by_sms_contact(phone_e164 text)
RETURNS TABLE (business_id uuid, last_sent_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT c.business_id, max(sent.at) AS last_sent_at
  FROM public.contacts c
  LEFT JOIN LATERAL (
    SELECT m.created_at AS at
    FROM public.conversations v
    JOIN public.messages m ON m.conversation_id = v.id AND m.business_id = c.business_id
    WHERE v.contact_id = c.id AND v.business_id = c.business_id
      AND m.direction = 'outbound' AND m.channel = 'sms' AND m.provider_message_id IS NOT NULL
    UNION ALL
    SELECT n.updated_at
    FROM public.appointments a
    JOIN public.notifications n ON n.related_id = a.id AND n.business_id = c.business_id
    WHERE a.contact_id = c.id AND a.business_id = c.business_id
      AND n.channel = 'sms' AND n.provider_message_id IS NOT NULL
    UNION ALL
    SELECT o.updated_at
    FROM public.appointment_change_verifications o
    WHERE o.contact_id = c.id AND o.business_id = c.business_id
      AND o.status IN ('otp_sent', 'otp_verified', 'used', 'failed')
  ) sent ON true
  WHERE c.phone = phone_e164
  GROUP BY c.business_id
  ORDER BY max(sent.at) DESC NULLS LAST, c.business_id
$$;

REVOKE ALL ON FUNCTION app.resolve_businesses_by_sms_contact(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_businesses_by_sms_contact(text) TO lobbystack_app, lobbystack_worker;
