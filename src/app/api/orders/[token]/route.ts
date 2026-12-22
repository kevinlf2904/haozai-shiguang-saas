import { NextRequest } from "next/server";
import { selectWithOptionalColumn } from "@/lib/optional-columns.mjs";
import { selectWithItemNotes } from "@/lib/item-notes.mjs";
import { selectWithPickupColumns } from "@/lib/pickup-time.mjs";
import { findTrackedOrder, orderNotFound, trackingJson } from "@/lib/tracked-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ORDER_SELECT = "id,order_number,status,payment_status,total,fulfillment,table_label,created_at,"
  + "tenants!orders_tenant_id_fkey(name,slug,phone),"
  + "order_items(id,product_name,unit_price,quantity,line_total,order_item_options(group_name,option_name,price_delta))";

export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const found = await findTrackedOrder((await context.params).token);
  if (found.response) return found.response;

  const { data: order, error } = await selectWithItemNotes(
    noted => selectWithOptionalColumn(cancellable => selectWithPickupColumns(
      columns => found.supabase.from("orders").select(columns).eq("id", found.orderId).maybeSingle(),
      "requested_pickup_at,due_at", cancellable), "customer_cancelled_at", noted),
    ORDER_SELECT,
  );
  if (error || !order) return orderNotFound();
  return trackingJson({ order });
}
