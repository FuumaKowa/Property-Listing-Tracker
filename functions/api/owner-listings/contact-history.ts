import {handleOwnerListings} from '../_owner-listings';
export const onRequestGet=(context:Parameters<typeof handleOwnerListings>[0])=>handleOwnerListings({...context,action:'contact-history'});
